import { useEffect, useRef } from 'react';
import './ConfirmDialog.css';

export interface ChoiceButton<T extends string = string> {
  label: string;
  value: T;
  kind?: 'primary' | 'secondary' | 'danger';
}

interface ChoiceDialogProps<T extends string> {
  title: string;
  message: string;
  buttons: ChoiceButton<T>[];
  // Chosen on Escape or a click outside the dialog
  cancelValue: T;
  onChoose: (value: T) => void;
}

/**
 * A dialog with any number of buttons, e.g. Save / Don't Save / Cancel. Enter picks the first button,
 * unless one of the dialog's buttons has focus: then that button does its own action.
 */
export const ChoiceDialog = <T extends string>({ title, message, buttons, cancelValue, onChoose }: ChoiceDialogProps<T>) => {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Focus can still be on whatever opened the dialog (e.g. a tab's close button); Enter must not activate that
    const isOwnButton = (target: EventTarget | null) =>
      target instanceof HTMLButtonElement && !!dialogRef.current?.contains(target);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onChoose(cancelValue);
      } else if (e.key === 'Enter' && buttons.length > 0 && !isOwnButton(e.target)) {
        e.preventDefault();
        onChoose(buttons[0].value);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [buttons, cancelValue, onChoose]);

  const buttonClass = (kind: ChoiceButton['kind']) =>
    kind === 'danger' ? 'btn btn-danger' : kind === 'secondary' ? 'btn btn-secondary' : 'btn btn-primary';

  return (
    <div className="confirm-dialog-overlay" onClick={() => onChoose(cancelValue)}>
      <div ref={dialogRef} className="confirm-dialog" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="confirm-dialog-header">
          <h2>{title}</h2>
        </div>
        <div className="confirm-dialog-body">
          <p style={{ whiteSpace: 'pre-line' }}>{message}</p>
        </div>
        <div className="confirm-dialog-footer">
          {/* Listed in reverse so the first (default) button ends up on the right, like ConfirmDialog */}
          {[...buttons].reverse().map(button => (
            <button key={button.value} className={buttonClass(button.kind)} onClick={() => onChoose(button.value)}>
              {button.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
