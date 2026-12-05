import org.apache.fop.apps.*;
import org.apache.fop.apps.io.ResourceResolverFactory;
import javax.xml.transform.*;
import javax.xml.transform.sax.SAXResult;
import javax.xml.transform.stream.StreamSource;
import java.io.*;
import java.nio.file.*;
import java.util.HashMap;
import java.util.Map;
import com.google.gson.*;

/**
 * FOP Server - Keeps FOP instance alive and processes PDF generation requests via stdin/stdout
 * Communication protocol: JSON messages on stdin, responses on stdout
 */
public class FopServer {
    private static final Gson gson = new Gson();
    // FOP resolves relative URIs in the FO (fo:external-graphic, fonts, ...) against the factory's
    // base URI, and in FOP 2.x that is fixed when the factory is created. So we keep one factory per
    // base directory (the workspace's xsl folder) instead of one for the whole process.
    private static final Map<String, FopFactory> fopFactories = new HashMap<String, FopFactory>();
    // Set when only the pre-2.0 API is available. Those versions take the base URL per user agent,
    // so one factory is shared and setBaseURL is called on each request.
    private static boolean legacyFopApi = false;
    private static TransformerFactory transformerFactory;
    
    public static void main(String[] args) {
        try {
            // Initialize FOP factory once
            initializeFop();
            
            // Signal ready
            sendResponse(new Response("ready", "FOP Server initialized and ready", null, null));
            
            // Process commands from stdin
            BufferedReader reader = new BufferedReader(new InputStreamReader(System.in));
            String line;
            
            while ((line = reader.readLine()) != null) {
                try {
                    processCommand(line);
                } catch (Exception e) {
                    sendError("Command processing error: " + e.getMessage(), getStackTrace(e), 0);
                }
            }
        } catch (Exception e) {
            sendError("Fatal error: " + e.getMessage(), getStackTrace(e), 0);
            System.exit(1);
        }
    }
    
    private static void initializeFop() throws Exception {
        // Create a factory up front so FOP's classes are loaded and API problems show up at startup.
        // Requests without a working directory also use this one.
        getFopFactory(new File(System.getProperty("user.dir")));
        
        // Create transformer factory
        transformerFactory = TransformerFactory.newInstance();
        
        // Try to configure security features (may not be supported in older versions)
        try {
            transformerFactory.setFeature("http://javax.xml.XMLConstants/feature/secure-processing", true);
        } catch (Exception e) {
            // Ignore if not supported
        }
        
        // Try to set attributes (may not be supported by all implementations)
        try {
            transformerFactory.setAttribute("http://javax.xml.XMLConstants/property/accessExternalStylesheet", "all");
        } catch (Exception e) {
            // Ignore if not supported
        }
        try {
            transformerFactory.setAttribute("http://javax.xml.XMLConstants/property/accessExternalSchema", "all");
        } catch (Exception e) {
            // Ignore if not supported
        }
    }
    
    /** Returns the cached factory for baseDir, creating it on first use. */
    private static FopFactory getFopFactory(File baseDir) throws Exception {
        String key = legacyFopApi ? "" : baseDir.getCanonicalPath();
        FopFactory factory = fopFactories.get(key);
        if (factory == null) {
            factory = createFopFactory(baseDir);
            fopFactories.put(legacyFopApi ? "" : key, factory);
        }
        return factory;
    }
    
    private static FopFactory createFopFactory(File baseDir) throws Exception {
        try {
            // FOP 2.x: relative URIs resolve against this base URI
            return FopFactory.newInstance(baseDir.toURI());
        } catch (NoSuchMethodError e1) {
            // Pre-2.0 FOP: parameterless newInstance, base URL is set on each user agent instead.
            // Called through reflection because that method doesn't exist in the FOP we compile against.
            try {
                java.lang.reflect.Method method = FopFactory.class.getMethod("newInstance");
                FopFactory factory = (FopFactory) method.invoke(null);
                legacyFopApi = true;
                return factory;
            } catch (Exception e2) {
                throw new Exception("Unable to create FOP factory - no compatible API found for this FOP version. " +
                                  "Tried FopFactory.newInstance(URI) and the parameterless newInstance().", e2);
            }
        }
    }
    
    /** Pre-2.0 FOP only: set the base URL on the user agent, through reflection. */
    private static void setLegacyBaseUrl(FOUserAgent userAgent, File baseDir) {
        try {
            java.lang.reflect.Method method = userAgent.getClass().getMethod("setBaseURL", String.class);
            method.invoke(userAgent, baseDir.toURI().toString());
        } catch (Exception e) {
            // Not available: relative resources fall back to FOP's default resolution
        }
    }
    
    /**
     * Drops FOP's cached images so that an image edited on disk shows up in the next preview.
     * Images are re-read on each generation, which is what a live editor needs.
     */
    private static void clearImageCache(FopFactory factory) {
        try {
            factory.getImageManager().getCache().clearCache();
        } catch (Throwable t) {
            // Older FOP/xmlgraphics versions without this API: keep the cache
        }
    }
    
    private static void processCommand(String jsonCommand) {
        try {
            Command cmd = gson.fromJson(jsonCommand, Command.class);
            
            if ("generate".equals(cmd.action)) {
                generatePdf(cmd);
            } else if ("ping".equals(cmd.action)) {
                Response resp = new Response("pong", "Server is alive", null, null);
                resp.requestId = cmd.requestId;
                sendResponse(resp);
            } else if ("shutdown".equals(cmd.action)) {
                Response resp = new Response("shutdown", "Shutting down", null, null);
                resp.requestId = cmd.requestId;
                sendResponse(resp);
                System.exit(0);
            } else {
                sendError("Unknown action: " + cmd.action, null, cmd.requestId);
            }
        } catch (JsonSyntaxException e) {
            sendError("Invalid JSON: " + e.getMessage(), getStackTrace(e), 0);
        }
    }
    
    private static void generatePdf(Command cmd) {
        long startTime = System.currentTimeMillis();
        ByteArrayOutputStream pdfOutputStream = new ByteArrayOutputStream();
        
        try {
            // Validate inputs
            if (cmd.xmlPath == null || cmd.xslPath == null || cmd.outputPath == null) {
                sendError("Missing required parameters: xmlPath, xslPath, or outputPath", null, cmd.requestId);
                return;
            }
            
            File xmlFile = new File(cmd.xmlPath);
            File xslFile = new File(cmd.xslPath);
            
            if (!xmlFile.exists()) {
                sendError("XML file not found: " + cmd.xmlPath, null, cmd.requestId);
                return;
            }
            if (!xslFile.exists()) {
                sendError("XSL file not found: " + cmd.xslPath, null, cmd.requestId);
                return;
            }
            
            // The working directory (the workspace's xsl folder) is the base for relative URIs:
            // images and other resources referenced from the FO, and document() calls in the XSLT.
            File workingDirectory = null;
            if (cmd.workingDir != null) {
                File dir = new File(cmd.workingDir);
                if (dir.isDirectory()) {
                    workingDirectory = dir;
                }
            }
            File baseDir = workingDirectory != null ? workingDirectory : new File(System.getProperty("user.dir"));
            
            FopFactory fopFactory = getFopFactory(baseDir);
            clearImageCache(fopFactory);
            
            // Create FOP user agent
            FOUserAgent foUserAgent = fopFactory.newFOUserAgent();
            if (legacyFopApi) {
                setLegacyBaseUrl(foUserAgent, baseDir);
            }
            
            // Create FOP instance
            Fop fop = fopFactory.newFop(MimeConstants.MIME_PDF, foUserAgent, pdfOutputStream);
            
            // Setup XSLT transformer with proper URIResolver
            Source xsltSource = new StreamSource(xslFile);
            xsltSource.setSystemId(xslFile.toURI().toString());
            
            Transformer transformer = transformerFactory.newTransformer(xsltSource);
            
            // Set URI resolver for the transformer to resolve relative imports
            if (workingDirectory != null) {
                final File resolverBaseDir = workingDirectory;
                transformer.setURIResolver(new javax.xml.transform.URIResolver() {
                    public Source resolve(String href, String base) throws TransformerException {
                        try {
                            File resolvedFile = new File(resolverBaseDir, href);
                            if (!resolvedFile.exists()) {
                                resolvedFile = new File(href);
                            }
                            if (resolvedFile.exists()) {
                                StreamSource source = new StreamSource(resolvedFile);
                                source.setSystemId(resolvedFile.toURI().toString());
                                return source;
                            }
                        } catch (Exception e) {
                            // Fall through to default resolution
                        }
                        return null;
                    }
                });
            }
            
            // Setup input XML
            Source xmlSource = new StreamSource(xmlFile);
            xmlSource.setSystemId(xmlFile.toURI().toString());
            
            // Setup output (FOP SAXResult)
            Result result = new SAXResult(fop.getDefaultHandler());
            
            // Transform and generate PDF
            transformer.transform(xmlSource, result);
            
            // Get PDF bytes
            byte[] pdfBytes = pdfOutputStream.toByteArray();
            
            // Write to output file
            Files.write(Paths.get(cmd.outputPath), pdfBytes);
            
            long duration = System.currentTimeMillis() - startTime;
            
            // Send success response with PDF data
            Response response = new Response(
                "success",
                "PDF generated successfully in " + duration + "ms",
                cmd.outputPath,
                pdfBytes
            );
            response.requestId = cmd.requestId;
            sendResponse(response);
            
        } catch (Exception e) {
            String errorMessage = e.getMessage();
            String errorClass = e.getClass().getName();
            
            // Build detailed error message
            StringBuilder detailedError = new StringBuilder();
            detailedError.append("PDF generation failed: ");
            detailedError.append(errorClass).append(": ");
            detailedError.append(errorMessage != null ? errorMessage : "Unknown error");
            
            // Check for common issues
            if (errorMessage != null) {
                if (errorMessage.contains("not a valid object reference")) {
                    detailedError.append("\n\nPossible cause: FOP configuration or resource resolution issue.");
                    detailedError.append("\nMake sure all XSL imports use correct paths relative to the XSL folder.");
                } else if (errorMessage.contains("Cannot find")) {
                    detailedError.append("\n\nPossible cause: Missing file or resource in XSL transformation.");
                }
            }
            
            sendError(detailedError.toString(), getStackTrace(e), cmd.requestId);
        } finally {
            try {
                pdfOutputStream.close();
            } catch (IOException ignored) {}
        }
    }
    
    private static void sendResponse(Response response) {
        // Send response as JSON to stdout
        // Use a delimiter to separate messages
        String json = gson.toJson(response);
        System.out.println("RESPONSE:" + json);
        System.out.flush();
    }
    
    private static void sendError(String message, String stackTrace, int requestId) {
        Response response = new Response("error", message, null, null);
        response.stackTrace = stackTrace;
        response.requestId = requestId;
        sendResponse(response);
    }
    
    private static String getStackTrace(Exception e) {
        StringWriter sw = new StringWriter();
        PrintWriter pw = new PrintWriter(sw);
        e.printStackTrace(pw);
        return sw.toString();
    }
    
    // Command structure
    static class Command {
        String action;
        String xmlPath;
        String xslPath;
        String outputPath;
        String workingDir;
        int requestId;
    }
    
    // Response structure
    static class Response {
        String status;
        String message;
        String outputPath;
        byte[] pdfData;
        String stackTrace;
        int requestId;
        
        Response(String status, String message, String outputPath, byte[] pdfData) {
            this.status = status;
            this.message = message;
            this.outputPath = outputPath;
            this.pdfData = pdfData;
        }
    }
}
