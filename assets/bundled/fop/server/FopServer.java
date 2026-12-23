import org.apache.fop.apps.*;
import org.apache.fop.apps.io.ResourceResolverFactory;
import javax.xml.transform.*;
import javax.xml.transform.sax.SAXResult;
import javax.xml.transform.stream.StreamSource;
import java.io.*;
import java.nio.file.*;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import com.google.gson.*;

/**
 * FOP Server - Keeps FOP instance alive and processes PDF generation requests via stdin/stdout
 * Communication protocol: JSON messages on stdin, responses on stdout
 */
public class FopServer {
    private static final Gson gson = new Gson();
    // The request being processed, so that an error escaping processCommand still answers it.
    // The app ignores a reply with another id and would wait for the timeout.
    private static int currentRequestId = 0;
    // FOP resolves relative URIs in the FO (fo:external-graphic, fonts, ...) against the factory's
    // base URI, and in FOP 2.x that is fixed when the factory is created. The FOP configuration file
    // (fop.xconf) is also read when the factory is created. So we keep one factory per base directory
    // (the workspace's xsl folder) and configuration file, instead of one for the whole process.
    private static final Map<String, CachedFactory> fopFactories = new HashMap<String, CachedFactory>();
    // Set when only the pre-2.0 API is available. Those versions take the base URL per user agent,
    // so one factory is shared and setBaseURL is called on each request.
    private static boolean legacyFopApi = false;
    private static TransformerFactory transformerFactory;
    
    public static void main(String[] args) {
        try {
            // Initialize FOP factory once
            initializeFop();
            
            // Signal ready
            sendResponse(new Response("ready", "FOP Server initialized and ready", null));
            
            // Process commands from stdin
            BufferedReader reader = new BufferedReader(new InputStreamReader(System.in));
            String line;
            
            while ((line = reader.readLine()) != null) {
                try {
                    processCommand(line);
                } catch (Throwable t) {
                    // Throwable, not Exception: an Error escaping here would end the server
                    sendError("Command processing error: " + t, getStackTrace(t), currentRequestId);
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
        getFopFactory(new File(System.getProperty("user.dir")), null);
        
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
    
    /**
     * Returns the cached factory for baseDir and configFile (null: no configuration), creating it on
     * first use. A configuration file that changed on disk since the factory was built (different
     * timestamp or size) gets a new factory, so edits to fop.xconf apply without a restart.
     */
    private static FopFactory getFopFactory(File baseDir, File configFile) throws Exception {
        String configPath = configFile == null ? "" : configFile.getCanonicalPath();
        String stamp = configFile == null ? "" : configFile.lastModified() + ":" + configFile.length();
        String key = (legacyFopApi ? "" : baseDir.getCanonicalPath()) + "|" + configPath;
        CachedFactory cached = fopFactories.get(key);
        if (cached == null || !cached.configStamp.equals(stamp)) {
            FopFactory factory = createFopFactory(baseDir, configFile);
            // legacyFopApi may only have been found out by the call above
            key = (legacyFopApi ? "" : baseDir.getCanonicalPath()) + "|" + configPath;
            cached = new CachedFactory(factory, stamp);
            fopFactories.put(key, cached);
        }
        return cached.factory;
    }

    private static FopFactory createFopFactory(File baseDir, File configFile) throws Exception {
        if (configFile != null) {
            if (!legacyFopApi) {
                try {
                    return createConfiguredFactory(baseDir, configFile);
                } catch (LinkageError e) {
                    // FopConfParser doesn't exist before FOP 2.0: use the old API below
                }
            }
            return createLegacyConfiguredFactory(configFile);
        }
        try {
            // FOP 2.x: relative URIs resolve against this base URI
            return build(new FopFactoryBuilder(baseDir.toURI()));
        } catch (LinkageError e1) {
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
    
    /**
     * FOP 2.x: a factory built from configFile. Relative URIs in the FO still resolve against baseDir
     * (the xsl folder) unless the configuration sets <base>. Relative paths written in the
     * configuration itself resolve against the configuration file's folder (see resolveConfigPaths).
     */
    private static FopFactory createConfiguredFactory(File baseDir, File configFile) throws ConfigException {
        try {
            byte[] config = resolveConfigPaths(configFile);
            FopConfParser parser = new FopConfParser(new ByteArrayInputStream(config), baseDir.toURI());
            return build(parser.getFopFactoryBuilder());
        } catch (ConfigException e) {
            throw e;
        } catch (Exception e) {
            throw new ConfigException(configFile, e);
        }
    }

    /**
     * Builds a factory without FOP 2.12's image object cache. That cache would keep showing an image
     * that has changed on disk, and unlike the cache that clearImageCache empties, it can't be cleared.
     * Called through reflection because older versions don't have setImageCache.
     */
    private static FopFactory build(FopFactoryBuilder builder) {
        try {
            FopFactoryBuilder.class.getMethod("setImageCache", boolean.class).invoke(builder, false);
        } catch (Exception e) {
            // Before FOP 2.12: there is no such cache
        }
        return builder.build();
    }

    /**
     * Pre-2.0 FOP: FopFactory.newInstance() plus setUserConfig(File), through reflection because those
     * methods don't exist in the FOP we compile against. Paths in the file resolve as that FOP version does.
     */
    private static FopFactory createLegacyConfiguredFactory(File configFile) throws Exception {
        FopFactory factory;
        try {
            factory = (FopFactory) FopFactory.class.getMethod("newInstance").invoke(null);
            legacyFopApi = true;
        } catch (Exception e) {
            throw new Exception("Unable to create FOP factory - no compatible API found for this FOP version.", e);
        }
        try {
            factory.getClass().getMethod("setUserConfig", File.class).invoke(factory, configFile);
        } catch (java.lang.reflect.InvocationTargetException e) {
            throw new ConfigException(configFile, e.getCause() != null ? e.getCause() : e);
        } catch (Exception e) {
            throw new ConfigException(configFile, e);
        }
        return factory;
    }

    /**
     * Returns the configuration file's content with its relative paths made absolute against the file's
     * own folder, the way people expect paths in a config file to work: <base>, <font-base>,
     * <hyphenation-base>, font <directory> and renderer <output-profile> entries if they are relative,
     * and, when there is no <font-base>, one is added so that font URLs (embed-url, metrics-url) are
     * relative to the file too. Without this, FOP would resolve
     * them against the xsl folder (the default base for the FO) or the server's working directory.
     */
    static byte[] resolveConfigPaths(File configFile) throws ConfigException {
        try {
            javax.xml.parsers.DocumentBuilderFactory dbf = javax.xml.parsers.DocumentBuilderFactory.newInstance();
            dbf.setNamespaceAware(true);
            org.w3c.dom.Document doc = dbf.newDocumentBuilder().parse(configFile);
            org.w3c.dom.Element root = doc.getDocumentElement();
            java.net.URI configDir = configFile.getAbsoluteFile().getParentFile().toURI();

            boolean hasFontBase = false;
            for (org.w3c.dom.Node n = root.getFirstChild(); n != null; n = n.getNextSibling()) {
                if (n.getNodeType() != org.w3c.dom.Node.ELEMENT_NODE) continue;
                String name = n.getLocalName() != null ? n.getLocalName() : n.getNodeName();
                if ("base".equals(name) || "font-base".equals(name) || "hyphenation-base".equals(name)) {
                    if ("font-base".equals(name)) hasFontBase = true;
                    String value = n.getTextContent().trim();
                    if (!value.isEmpty()) {
                        n.setTextContent(resolveAgainst(configDir, value));
                    }
                }
            }
            // Font folders (<directory>) are plain file paths that FOP opens relative to the process's
            // working directory, not <font-base>, so make relative ones absolute here
            org.w3c.dom.NodeList all = doc.getElementsByTagNameNS("*", "*");
            for (int i = 0; i < all.getLength(); i++) {
                org.w3c.dom.Node n = all.item(i);
                String name = n.getLocalName() != null ? n.getLocalName() : n.getNodeName();
                String value = n.getTextContent().trim();
                if (value.isEmpty()) continue;
                if ("directory".equals(name)) {
                    if (!new File(value).isAbsolute()) {
                        n.setTextContent(new File(new File(configDir), value).getAbsolutePath());
                    }
                } else if ("output-profile".equals(name)) {
                    // The ICC profile of a renderer (PDF/A, PDF/X); FOP would resolve it against <base>
                    n.setTextContent(resolveAgainst(configDir, value));
                }
            }
            if (!hasFontBase) {
                org.w3c.dom.Element fontBase = doc.createElementNS(root.getNamespaceURI(), "font-base");
                fontBase.setTextContent(configDir.toString());
                root.insertBefore(fontBase, root.getFirstChild());
            }

            ByteArrayOutputStream out = new ByteArrayOutputStream();
            TransformerFactory.newInstance().newTransformer()
                .transform(new javax.xml.transform.dom.DOMSource(doc), new javax.xml.transform.stream.StreamResult(out));
            return out.toByteArray();
        } catch (Exception e) {
            throw new ConfigException(configFile, e);
        }
    }

    /** value as an absolute URI: kept if already absolute, else resolved against dir (a folder URI). */
    private static String resolveAgainst(java.net.URI dir, String value) {
        // Windows paths like C:\fonts are absolute too, but aren't URIs
        File asFile = new File(value);
        if (asFile.isAbsolute()) {
            return asFile.toURI().toString();
        }
        try {
            java.net.URI uri = new java.net.URI(value.replace('\\', '/').replace(" ", "%20"));
            if (uri.isAbsolute()) return value;
            return dir.resolve(uri).toString();
        } catch (java.net.URISyntaxException e) {
            return new File(new File(dir), value).toURI().toString();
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
            currentRequestId = 0;
            Command cmd = gson.fromJson(jsonCommand, Command.class);
            currentRequestId = cmd.requestId;
            
            if ("generate".equals(cmd.action)) {
                generatePdf(cmd);
            } else if ("ping".equals(cmd.action)) {
                Response resp = new Response("pong", "Server is alive", null);
                resp.requestId = cmd.requestId;
                sendResponse(resp);
            } else if ("shutdown".equals(cmd.action)) {
                Response resp = new Response("shutdown", "Shutting down", null);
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
        // Errors and warnings with their file and line, sent back with the response
        final Diagnostics diagnostics = new Diagnostics();
        // The FO the stylesheet generates; written in step 1, rendered by FOP in step 2
        File foFile = null;
        boolean foWritten = false;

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

            // Optional FOP configuration file (the workspace's fop.xconf)
            File configFile = null;
            if (cmd.configPath != null && !cmd.configPath.isEmpty()) {
                configFile = new File(cmd.configPath);
                if (!configFile.isFile()) {
                    sendError("FOP configuration file not found: " + cmd.configPath, null, cmd.requestId);
                    return;
                }
            }

            FopFactory fopFactory;
            try {
                fopFactory = getFopFactory(baseDir, configFile);
            } catch (ConfigException e) {
                sendError(e.getMessage(), getStackTrace(e), cmd.requestId);
                return;
            }
            clearImageCache(fopFactory);
            
            // Create FOP user agent
            FOUserAgent foUserAgent = fopFactory.newFOUserAgent();
            if (legacyFopApi) {
                setLegacyBaseUrl(foUserAgent, baseDir);
            }
            foFile = new File(cmd.foPath != null && !cmd.foPath.isEmpty() ? cmd.foPath : withExtension(cmd.outputPath, ".fo"));

            // Create FOP instance
            Fop fop = fopFactory.newFop(MimeConstants.MIME_PDF, foUserAgent, pdfOutputStream);

            // Setup XSLT transformer with proper URIResolver
            Source xsltSource = new StreamSource(xslFile);
            xsltSource.setSystemId(xslFile.toURI().toString());

            // Stylesheet errors (while compiling) and XML/XSLT errors and warnings (while transforming)
            ErrorListener errorListener = new DiagnosticErrorListener(diagnostics, xmlFile);
            diagnostics.stage = "xslt";
            transformerFactory.setErrorListener(errorListener);
            Transformer transformer = transformerFactory.newTransformer(xsltSource);
            transformer.setErrorListener(errorListener);
            diagnostics.stage = "transform";
            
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
            
            // Step 1: the stylesheet writes the FO to a file, one element per line (see FoWriter)
            Writer foOut = new BufferedWriter(new OutputStreamWriter(new FileOutputStream(foFile), "UTF-8"));
            FoWriter foWriter = new FoWriter(foOut);
            try {
                transformer.transform(xmlSource, new SAXResult(foWriter));
            } finally {
                foOut.close();
            }
            foWritten = true;

            // Step 2: FOP renders that file. Parsing it from the file gives FOP's messages its lines and columns.
            diagnostics.stage = "fo";
            listenForFopEvents(foUserAgent, diagnostics, foFile, foWriter);
            javax.xml.parsers.SAXParserFactory parserFactory = javax.xml.parsers.SAXParserFactory.newInstance();
            parserFactory.setNamespaceAware(true);
            org.xml.sax.XMLReader foReader = parserFactory.newSAXParser().getXMLReader();
            foReader.setContentHandler(fop.getDefaultHandler());
            foReader.parse(new org.xml.sax.InputSource(foFile.toURI().toString()));
            
            // Get PDF bytes
            byte[] pdfBytes = pdfOutputStream.toByteArray();
            
            // Write to output file
            Files.write(Paths.get(cmd.outputPath), pdfBytes);
            
            long duration = System.currentTimeMillis() - startTime;
            
            // Send success response. The PDF itself is only written to outputPath;
            // sending its bytes over stdout too would bloat every response.
            Response response = new Response(
                "success",
                "PDF generated successfully in " + duration + "ms",
                cmd.outputPath
            );
            response.requestId = cmd.requestId;
            response.diagnostics = diagnostics.finish();
            response.foPath = foFile.getPath();
            sendResponse(response);

        } catch (Exception e) {
            // A malformed input XML reaches us without its location: the JDK's XSLT processor wraps the
            // parse error in an exception that drops it. Parsing the XML again on its own recovers it.
            if (cmd.xmlPath != null) {
                org.xml.sax.SAXParseException xmlError = parseError(new File(cmd.xmlPath));
                if (xmlError != null) {
                    diagnostics.replaceWithParseError(xmlError);
                }
            }
            // The error listeners usually saw this error already, with its location. If not (FOP errors,
            // I/O problems), describe it from the exception.
            if (!diagnostics.hasErrors()) {
                diagnostics.addException(e);
            }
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
            
            Response response = new Response("error", detailedError.toString(), null);
            response.stackTrace = getStackTrace(e);
            response.requestId = cmd.requestId;
            response.diagnostics = diagnostics.finish();
            // A complete FO helps to find what FOP didn't like; a partial one (the stylesheet failed) doesn't
            if (foWritten) response.foPath = foFile.getPath();
            sendResponse(response);
        } catch (StackOverflowError e) {
            // Usually a template or function that calls itself without end. The stack unwinds,
            // so the server is fine and keeps running.
            // With the FO written in full, the overflow happened while FOP rendered it (deeply nested FO)
            String message = foWritten
                ? "Stack overflow while FOP rendered the FO: it is probably nested too deeply."
                : "Stack overflow: the stylesheet probably calls a template or function recursively without end.";
            diagnostics.add("error", foWritten ? "fo" : "xslt", message, null, -1, -1);
            Response response = new Response("error", "PDF generation failed: " + message, null);
            response.requestId = cmd.requestId;
            response.diagnostics = diagnostics.finish();
            if (foWritten) response.foPath = foFile.getPath();
            sendResponse(response);
        } catch (OutOfMemoryError e) {
            // Unlike a stack overflow, this can leave the JVM in a bad state. The app restarts the server
            // when it sees outOfMemory. The request's objects are unreachable by now, so there's room to reply.
            pdfOutputStream = null;
            Response response = new Response("error", "PDF generation ran out of memory.", null);
            response.outOfMemory = true;
            response.requestId = cmd.requestId;
            sendResponse(response);
        } catch (Throwable t) {
            // Any other Error, such as a NoSuchMethodError or LinkageError from an older FOP the user chose,
            // or an InternalError from AWT. Report it like an exception; the server keeps running.
            diagnostics.addException(t);
            Response response = new Response("error", "PDF generation failed: " + t, null);
            response.stackTrace = getStackTrace(t);
            response.requestId = cmd.requestId;
            response.diagnostics = diagnostics.finish();
            // Usually an older FOP failing in step 2, on a complete FO, which is then the thing to look at
            if (foWritten) response.foPath = foFile.getPath();
            sendResponse(response);
        } finally {
            // The factory is shared; don't keep this request's listener on it
            transformerFactory.setErrorListener(new DiagnosticErrorListener(null, null));
            try {
                if (pdfOutputStream != null) pdfOutputStream.close();
            } catch (IOException ignored) {}
        }
    }
    
    /** path with its extension replaced, e.g. preview-1.pdf to preview-1.fo */
    private static String withExtension(String path, String extension) {
        int slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
        int dot = path.lastIndexOf('.');
        return (dot > slash ? path.substring(0, dot) : path) + extension;
    }

    private static void sendResponse(Response response) {
        // Send response as JSON to stdout
        // Use a delimiter to separate messages
        String json = gson.toJson(response);
        System.out.println("RESPONSE:" + json);
        System.out.flush();
    }
    
    private static void sendError(String message, String stackTrace, int requestId) {
        Response response = new Response("error", message, null);
        response.stackTrace = stackTrace;
        response.requestId = requestId;
        sendResponse(response);
    }
    
    private static String getStackTrace(Throwable e) {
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
        // Where to write the generated FO; next to outputPath, with .fo, if not set
        String foPath;
        String workingDir;
        // FOP configuration file to use, or null for FOP's defaults
        String configPath;
        int requestId;
    }

    static class CachedFactory {
        final FopFactory factory;
        // Timestamp and size of the configuration file the factory was built from ("" without one)
        final String configStamp;

        CachedFactory(FopFactory factory, String configStamp) {
            this.factory = factory;
            this.configStamp = configStamp;
        }
    }

    /** The FOP configuration file can't be read or used. The message names the file. */
    static class ConfigException extends Exception {
        ConfigException(File configFile, Throwable cause) {
            super("Invalid FOP configuration file " + configFile.getAbsolutePath() + ": " + describe(cause), cause);
        }

        private static String describe(Throwable t) {
            if (t instanceof org.xml.sax.SAXParseException) {
                org.xml.sax.SAXParseException p = (org.xml.sax.SAXParseException) t;
                return "line " + p.getLineNumber() + ", column " + p.getColumnNumber() + ": " + p.getMessage();
            }
            String message = t.getMessage();
            return message != null ? message : t.getClass().getName();
        }
    }
    
    /** The well-formedness error in an XML file, or null if it parses (or can't be read at all) */
    private static org.xml.sax.SAXParseException parseError(File xmlFile) {
        try {
            javax.xml.parsers.SAXParserFactory spf = javax.xml.parsers.SAXParserFactory.newInstance();
            spf.setNamespaceAware(true);
            spf.newSAXParser().parse(xmlFile, new org.xml.sax.helpers.DefaultHandler() {
                public void fatalError(org.xml.sax.SAXParseException e) throws org.xml.sax.SAXException {
                    throw e;
                }
            });
            return null;
        } catch (org.xml.sax.SAXParseException e) {
            if (e.getSystemId() == null) {
                return new org.xml.sax.SAXParseException(e.getMessage(), null, xmlFile.toURI().toString(),
                                                          e.getLineNumber(), e.getColumnNumber());
            }
            return e;
        } catch (Exception e) {
            return null;
        }
    }

    private static boolean sameUri(String a, String b) {
        try {
            return new File(new java.net.URI(a)).equals(new File(new java.net.URI(b)));
        } catch (Exception e) {
            return a.equalsIgnoreCase(b);
        }
    }

    // "(See position 12:5)" that FOP's messages end with; the location is reported separately
    private static final java.util.regex.Pattern FOP_POSITION =
        java.util.regex.Pattern.compile("\\s*\\(See position -?\\d+:-?\\d+\\)");

    /**
     * Reports FOP's warnings and errors (overflowing content, missing fonts, invalid FO, ...), located
     * in the generated FO file when FOP knows where.
     */
    private static void listenForFopEvents(FOUserAgent userAgent, final Diagnostics diagnostics, final File foFile, final FoWriter foWriter) {
        final String foUri = foFile.toURI().toString();
        try {
            userAgent.getEventBroadcaster().addEventListener(new org.apache.fop.events.EventListener() {
                public void processEvent(org.apache.fop.events.Event event) {
                    org.apache.fop.events.model.EventSeverity severity = event.getSeverity();
                    String level;
                    if (severity == org.apache.fop.events.model.EventSeverity.FATAL
                            || severity == org.apache.fop.events.model.EventSeverity.ERROR) {
                        level = "error";
                    } else if (severity == org.apache.fop.events.model.EventSeverity.WARN) {
                        level = "warning";
                    } else {
                        return; // INFO: progress messages
                    }
                    String message;
                    try {
                        message = org.apache.fop.events.EventFormatter.format(event);
                    } catch (Throwable t) {
                        message = event.getEventID();
                    }
                    String systemId = null;
                    int line = -1, column = -1;
                    Object loc = event.getParam("loc");
                    if (loc instanceof org.xml.sax.Locator) {
                        org.xml.sax.Locator locator = (org.xml.sax.Locator) loc;
                        line = locator.getLineNumber();
                        column = locator.getColumnNumber();
                        systemId = locator.getSystemId() != null ? locator.getSystemId() : foUri;
                        // FOP locates an element at the end of its start tag; point at its "<" instead
                        int[] start = sameUri(systemId, foUri) ? foWriter.elementStart(line, column) : null;
                        if (start != null) {
                            line = start[0];
                            column = start[1];
                        }
                    }
                    if (message != null) message = FOP_POSITION.matcher(message).replaceAll("");
                    diagnostics.add(level, "fo", message, line > 0 ? systemId : null, line, column);
                }
            });
        } catch (Throwable t) {
            // FOP without the event API: its messages still reach its log
        }
    }

    /** An error or warning, with the file and position it comes from when known */
    static class Diagnostic {
        String severity; // "error" or "warning"
        String source;   // "xml", "xslt" or "fo"
        String message;
        String file;     // Absolute path; null when the location isn't a file (e.g. FOP's in-memory FO)
        Integer line;    // 1-based, null when unknown
        Integer column;  // 1-based, null when unknown
    }

    /** The diagnostics of one request */
    static class Diagnostics {
        // A broken document can produce the same FOP warning hundreds of times
        private static final int MAX_ITEMS = 100;
        final List<Diagnostic> items = new ArrayList<Diagnostic>();
        // "xslt" while compiling the stylesheet, "transform" while running it, "fo" while FOP renders the FO
        String stage = "xslt";
        // Set once the input XML failed to parse: the XSLT processor then reports the same error
        // again, wrapped and without a location
        boolean xmlParseFailed = false;

        // "file:/C:/ws/xsl/a.xsl: line 5: message", how the JDK's XSLT compiler puts locations in messages
        private static final java.util.regex.Pattern LOCATION_IN_MESSAGE =
            java.util.regex.Pattern.compile("^(file:\\S.*?|[A-Za-z]:[\\\\/].*?): line (\\d+): (.*)$", java.util.regex.Pattern.DOTALL);
        // "javax.xml.transform.TransformerException: " and the like, in front of messages
        private static final java.util.regex.Pattern CLASS_PREFIX =
            java.util.regex.Pattern.compile("^(?:[a-z][\\w$]*\\.)+[A-Z][\\w$]*(?:Exception|Error): ");

        /** The items to send: without a generic compile failure when the actual errors are there too */
        List<Diagnostic> finish() {
            boolean located = false;
            for (Diagnostic d : items) {
                if ("error".equals(d.severity) && d.file != null) located = true;
            }
            if (located) {
                for (java.util.Iterator<Diagnostic> it = items.iterator(); it.hasNext(); ) {
                    Diagnostic d = it.next();
                    if (d.file == null && "Could not compile stylesheet".equals(d.message)) it.remove();
                }
            }
            return items;
        }

        /**
         * Records the input XML's parse error, dropping the copies of it the XSLT processor reported
         * without a location, and ignores any it reports later.
         */
        void replaceWithParseError(org.xml.sax.SAXParseException e) {
            String message = cleanMessage(e.getMessage());
            for (java.util.Iterator<Diagnostic> it = items.iterator(); it.hasNext(); ) {
                Diagnostic d = it.next();
                if (d.file == null && d.message.contains(message)) it.remove();
            }
            add("error", "xml", message, e.getSystemId(), e.getLineNumber(), e.getColumnNumber());
            xmlParseFailed = true;
        }

        static String cleanMessage(String message) {
            if (message == null) return "Unknown error";
            String m = message.trim();
            java.util.regex.Matcher prefix;
            while ((prefix = CLASS_PREFIX.matcher(m)).find()) {
                m = m.substring(prefix.end()).trim();
            }
            m = m.replace(" (No context info available)", "");
            return m.isEmpty() ? "Unknown error" : m;
        }

        boolean hasErrors() {
            for (Diagnostic d : items) {
                if ("error".equals(d.severity)) return true;
            }
            return false;
        }

        void add(String severity, String source, String message, String systemId, int line, int column) {
            message = cleanMessage(message);
            if (systemId == null) {
                java.util.regex.Matcher m = LOCATION_IN_MESSAGE.matcher(message);
                if (m.matches()) {
                    systemId = m.group(1);
                    line = Integer.parseInt(m.group(2));
                    column = -1;
                    message = cleanMessage(m.group(3));
                }
            }
            Diagnostic d = new Diagnostic();
            d.severity = severity;
            d.source = source;
            d.message = message;
            d.file = toFilePath(systemId);
            // A position without a file can't be shown anywhere
            d.line = d.file != null && line > 0 ? Integer.valueOf(line) : null;
            d.column = d.file != null && column > 0 ? Integer.valueOf(column) : null;
            for (Diagnostic e : items) {
                if (same(e.severity, d.severity) && same(e.message, d.message) && same(e.file, d.file)
                        && same(e.line, d.line) && same(e.column, d.column)) {
                    return;
                }
            }
            if (items.size() < MAX_ITEMS) items.add(d);
        }

        /** From an XSLT error: the locator if it has one, else the XML parse error inside it */
        void addTransformerException(String severity, TransformerException e, File xmlFile) {
            if (xmlParseFailed) return; // Already reported, with its location
            String systemId = null;
            int line = -1, column = -1;
            SourceLocator locator = e.getLocator();
            if (locator != null) {
                systemId = locator.getSystemId();
                line = locator.getLineNumber();
                column = locator.getColumnNumber();
            }
            org.xml.sax.SAXParseException parse = findCause(e, org.xml.sax.SAXParseException.class);
            if ((systemId == null || line <= 0) && parse != null) {
                systemId = parse.getSystemId();
                line = parse.getLineNumber();
                column = parse.getColumnNumber();
            }
            String message = e.getMessage();
            if (parse != null && (message == null || message.equals(parse.toString()) || message.contains(parse.getClass().getName()))) {
                message = parse.getMessage();
            }
            add(severity, sourceOf(systemId, xmlFile), message, systemId, line, column);
        }

        /** From an exception the listeners didn't see */
        void addException(Throwable e) {
            TransformerException te = findCause(e, TransformerException.class);
            if (te != null && (te.getLocator() != null || findCause(te, org.xml.sax.SAXParseException.class) != null)) {
                addTransformerException("error", te, null);
                return;
            }
            org.xml.sax.SAXParseException parse = findCause(e, org.xml.sax.SAXParseException.class);
            if (parse != null) {
                add("error", sourceOf(parse.getSystemId(), null), parse.getMessage(), parse.getSystemId(),
                    parse.getLineNumber(), parse.getColumnNumber());
                return;
            }
            // FOP errors (invalid FO and the like) come wrapped in a TransformerException; use the innermost message
            Throwable root = e;
            while (root.getCause() != null && root.getCause() != root) root = root.getCause();
            String message = root.getMessage() != null ? root.getMessage() : e.getMessage();
            boolean fromFop = root.getClass().getName().startsWith("org.apache.fop.");
            add("error", fromFop || stage.equals("fo") ? "fo" : "xslt", message, null, -1, -1);
        }

        private String sourceOf(String systemId, File xmlFile) {
            String file = toFilePath(systemId);
            if (xmlFile != null && file != null && file.equalsIgnoreCase(xmlFile.getAbsolutePath())) return "xml";
            if (file != null && file.toLowerCase().endsWith(".xml")) return "xml";
            if (file != null && file.toLowerCase().endsWith(".fo")) return "fo";
            return "xslt";
        }

        private static boolean same(Object a, Object b) {
            return a == null ? b == null : a.equals(b);
        }
    }

    /** Turns XSLT/XML errors and warnings into diagnostics. With null diagnostics it ignores everything but fatal errors. */
    static class DiagnosticErrorListener implements ErrorListener {
        private final Diagnostics diagnostics;
        private final File xmlFile;

        DiagnosticErrorListener(Diagnostics diagnostics, File xmlFile) {
            this.diagnostics = diagnostics;
            this.xmlFile = xmlFile;
        }

        public void warning(TransformerException e) {
            if (diagnostics != null) diagnostics.addTransformerException("warning", e, xmlFile);
        }

        // Recoverable: the transformation goes on, as with the default listener
        public void error(TransformerException e) {
            if (diagnostics != null) diagnostics.addTransformerException("error", e, xmlFile);
        }

        public void fatalError(TransformerException e) throws TransformerException {
            if (diagnostics != null) diagnostics.addTransformerException("error", e, xmlFile);
            throw e;
        }
    }

    /** The first cause of type in e's chain (e included), or null */
    static <T extends Throwable> T findCause(Throwable e, Class<T> type) {
        for (Throwable t = e; t != null; t = t.getCause() == t ? null : t.getCause()) {
            if (type.isInstance(t)) return type.cast(t);
            // Older exception types keep their cause elsewhere
            if (t instanceof TransformerException && ((TransformerException) t).getException() != null
                    && ((TransformerException) t).getException() != t.getCause()) {
                T inner = findCause(((TransformerException) t).getException(), type);
                if (inner != null) return inner;
            }
            if (t instanceof org.xml.sax.SAXException && ((org.xml.sax.SAXException) t).getException() != null
                    && ((org.xml.sax.SAXException) t).getException() != t.getCause()) {
                T inner = findCause(((org.xml.sax.SAXException) t).getException(), type);
                if (inner != null) return inner;
            }
        }
        return null;
    }

    /** A file: system id as an absolute path; other system ids as they are; null for null */
    static String toFilePath(String systemId) {
        if (systemId == null || systemId.isEmpty()) return null;
        if (!systemId.regionMatches(true, 0, "file:", 0, 5)) return systemId;
        try {
            return new File(new java.net.URI(systemId)).getAbsolutePath();
        } catch (Exception e) {
            // Unescaped characters (spaces, ...): strip the scheme by hand. "file:/C:/a", "file:///C:/a"
            String path = systemId.substring(5);
            while (path.startsWith("/") && path.length() > 2 && path.charAt(2) == ':') path = path.substring(1);
            while (path.startsWith("//")) path = path.substring(1);
            if (path.length() > 2 && path.charAt(0) == '/' && path.charAt(2) == ':') path = path.substring(1);
            try {
                path = java.net.URLDecoder.decode(path.replace("+", "%2B"), "UTF-8");
            } catch (Exception ignored) {}
            return new File(path).getAbsolutePath();
        }
    }

    /**
     * Writes the FO that the stylesheet produces to a file, one element per line, without changing its content.
     *
     * An XSLT serializer either puts everything on one line, which makes FOP's line numbers useless, or
     * indents by adding whitespace text, which can change the PDF (a space between two fo:inline). This
     * writer breaks lines only inside tags, before their closing ">" (or "/>"), where whitespace isn't
     * content. When text follows a tag, the tag isn't broken, so text keeps its exact place. Comments are
     * dropped: FOP ignores them.
     *
     * A parser locates an element at the end of its start tag, which this layout puts on the next line.
     * elementStart maps such a position back to where the element's "<" is.
     */
    static class FoWriter extends org.xml.sax.helpers.DefaultHandler {
        private final Writer out;
        private final Map<String, String> pendingNamespaces = new java.util.LinkedHashMap<String, String>();
        // Closing of the last tag (">" or "/>"), not written yet: what comes next decides whether a line break goes before it
        private String pendingClose = null;
        // Depth of the next tag
        private int depth = 0;
        // Set by startElement until something else happens, so an element without content becomes <x/>
        private boolean openStartTag = false;
        // Position after the last character written: 1-based line, characters on that line so far
        private int line = 1;
        private int column = 0;
        // Where the start tag whose closing is pending begins ({line, column} of its "<"), or null
        private int[] pendingStart = null;
        // Per line: the start tags that end on it, as {column of their last character, line and column of their "<"}
        private final Map<Integer, List<int[]>> startTagEnds = new HashMap<Integer, List<int[]>>();

        FoWriter(Writer out) {
            this.out = out;
        }

        public void startDocument() throws org.xml.sax.SAXException {
            write("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
        }

        public void endDocument() throws org.xml.sax.SAXException {
            flushClose(false);
            write("\n");
            try {
                out.flush();
            } catch (IOException e) {
                throw new org.xml.sax.SAXException(e);
            }
        }

        public void startPrefixMapping(String prefix, String uri) {
            pendingNamespaces.put(prefix == null ? "" : prefix, uri);
        }

        public void startElement(String uri, String localName, String qName, org.xml.sax.Attributes atts)
                throws org.xml.sax.SAXException {
            flushClose(true);
            pendingStart = new int[] { line, column + 1 };
            StringBuilder tag = new StringBuilder("<").append(qName);
            // Some processors also pass the declarations as xmlns attributes; write each one once
            Map<String, String> namespaces = new java.util.LinkedHashMap<String, String>(pendingNamespaces);
            pendingNamespaces.clear();
            List<String[]> attributes = new ArrayList<String[]>();
            for (int i = 0; i < atts.getLength(); i++) {
                String name = atts.getQName(i);
                if (name.equals("xmlns")) {
                    if (!namespaces.containsKey("")) namespaces.put("", atts.getValue(i));
                } else if (name.startsWith("xmlns:")) {
                    String prefix = name.substring(6);
                    if (!namespaces.containsKey(prefix)) namespaces.put(prefix, atts.getValue(i));
                } else {
                    attributes.add(new String[] { name, atts.getValue(i) });
                }
            }
            for (Map.Entry<String, String> ns : namespaces.entrySet()) {
                tag.append(ns.getKey().isEmpty() ? " xmlns" : " xmlns:" + ns.getKey());
                tag.append("=\"").append(escape(ns.getValue(), true)).append('"');
            }
            for (String[] a : attributes) {
                tag.append(' ').append(a[0]).append("=\"").append(escape(a[1], true)).append('"');
            }
            write(tag.toString());
            pendingClose = ">";
            openStartTag = true;
            depth++;
        }

        public void endElement(String uri, String localName, String qName) throws org.xml.sax.SAXException {
            depth--;
            if (openStartTag) {
                pendingClose = "/>";
                openStartTag = false;
                return;
            }
            flushClose(true);
            write("</" + qName);
            pendingClose = ">";
            pendingStart = null;
        }

        public void characters(char[] ch, int start, int length) throws org.xml.sax.SAXException {
            if (length == 0) return;
            flushClose(false);
            write(escape(new String(ch, start, length), false));
        }

        public void ignorableWhitespace(char[] ch, int start, int length) throws org.xml.sax.SAXException {
            characters(ch, start, length);
        }

        public void processingInstruction(String target, String data) throws org.xml.sax.SAXException {
            flushClose(false);
            write("<?" + target + (data == null || data.isEmpty() ? "" : " " + data) + "?>");
        }

        /** Writes the last tag's closing; before a tag, on a new line indented to that tag's depth */
        private void flushClose(boolean beforeTag) throws org.xml.sax.SAXException {
            openStartTag = false;
            if (pendingClose == null) return;
            StringBuilder s = new StringBuilder();
            if (beforeTag) {
                s.append('\n');
                for (int i = 0; i < depth; i++) s.append("  ");
            }
            s.append(pendingClose);
            pendingClose = null;
            write(s.toString());
            if (pendingStart != null) {
                List<int[]> ends = startTagEnds.get(line);
                if (ends == null) startTagEnds.put(line, ends = new ArrayList<int[]>());
                ends.add(new int[] { column, pendingStart[0], pendingStart[1] });
                pendingStart = null;
            }
        }

        /**
         * The {line, column} of the "<" of the element whose start tag ends at this position (as a parser
         * reports it: at or just after the tag's last character), or null if no start tag ends there.
         */
        int[] elementStart(int atLine, int atColumn) {
            List<int[]> ends = startTagEnds.get(atLine);
            if (ends == null) return null;
            int[] best = null;
            for (int[] end : ends) {
                // Parsers differ on whether the column is the tag's last character or the one after it
                if (end[0] <= atColumn && (best == null || end[0] > best[0])) best = end;
            }
            if (best == null) best = ends.get(0);
            return new int[] { best[1], best[2] };
        }

        private void write(String s) throws org.xml.sax.SAXException {
            for (int i = 0; i < s.length(); i++) {
                if (s.charAt(i) == '\n') {
                    line++;
                    column = 0;
                } else {
                    column++;
                }
            }
            try {
                out.write(s);
            } catch (IOException e) {
                throw new org.xml.sax.SAXException(e);
            }
        }

        /** Escapes text so that parsing it gives back exactly the same characters */
        static String escape(String s, boolean attribute) {
            StringBuilder b = null;
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                String r = null;
                switch (c) {
                    case '&': r = "&amp;"; break;
                    case '<': r = "&lt;"; break;
                    case '>': r = "&gt;"; break;
                    // Parsers turn CR (and CR LF) into LF, and tabs and line feeds in attributes into spaces
                    case '\r': r = "&#13;"; break;
                    case '"': if (attribute) r = "&quot;"; break;
                    case '\n': if (attribute) r = "&#10;"; break;
                    case '\t': if (attribute) r = "&#9;"; break;
                    default: break;
                }
                if (r != null) {
                    if (b == null) b = new StringBuilder(s.length() + 16).append(s, 0, i);
                    b.append(r);
                } else if (b != null) {
                    b.append(c);
                }
            }
            return b == null ? s : b.toString();
        }
    }

    // Response structure
    static class Response {
        String status;
        String message;
        String outputPath;
        String stackTrace;
        // Errors and warnings of a generate request, with locations (see Diagnostic)
        List<Diagnostic> diagnostics;
        int requestId;
        // Set when a request ran out of memory; the app then restarts the server
        boolean outOfMemory;
        // The FO file the stylesheet generated, when it was written completely
        String foPath;
        
        Response(String status, String message, String outputPath) {
            this.status = status;
            this.message = message;
            this.outputPath = outputPath;
        }
    }
}
