import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChoiceDialog, ChoiceButton } from '../../src/renderer/components/ChoiceDialog';

const buttons: ChoiceButton<'save' | 'discard' | 'cancel'>[] = [
  { label: 'Save', value: 'save', kind: 'primary' },
  { label: "Don't Save", value: 'discard', kind: 'danger' },
  { label: 'Cancel', value: 'cancel', kind: 'secondary' },
];

const renderDialog = () => {
  const onChoose = vi.fn();
  render(<ChoiceDialog title="Unsaved changes" message="Save?" buttons={buttons} cancelValue="cancel" onChoose={onChoose} />);
  return onChoose;
};

describe('ChoiceDialog', () => {
  it('Enter picks the first button when no button has focus', async () => {
    const onChoose = renderDialog();
    await userEvent.keyboard('{Enter}');
    expect(onChoose).toHaveBeenCalledExactlyOnceWith('save');
  });

  it('Enter on a focused button picks that button', async () => {
    const onChoose = renderDialog();
    screen.getByRole('button', { name: "Don't Save" }).focus();
    await userEvent.keyboard('{Enter}');
    expect(onChoose).toHaveBeenCalledExactlyOnceWith('discard');
  });

  it('Enter picks the first button when focus is on a button outside the dialog', async () => {
    const onChoose = vi.fn();
    const onOutside = vi.fn();
    render(
      <>
        <button onClick={onOutside}>Close tab</button>
        <ChoiceDialog title="Unsaved changes" message="Save?" buttons={buttons} cancelValue="cancel" onChoose={onChoose} />
      </>
    );
    screen.getByRole('button', { name: 'Close tab' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(onChoose).toHaveBeenCalledExactlyOnceWith('save');
    expect(onOutside).not.toHaveBeenCalled();
  });

  it('Escape and a click outside pick the cancel value', async () => {
    const onChoose = renderDialog();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(document.querySelector('.confirm-dialog-overlay')!);
    expect(onChoose.mock.calls).toEqual([['cancel'], ['cancel']]);
  });
});
