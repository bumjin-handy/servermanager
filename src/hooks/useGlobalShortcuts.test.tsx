import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useGlobalShortcuts, type ShortcutHandlers } from "./useGlobalShortcuts";

function Host({ handlers, overlayOpen = false }: { handlers: ShortcutHandlers; overlayOpen?: boolean }) {
  useGlobalShortcuts(handlers, { overlayOpen });
  return (
    <div>
      <input aria-label="입력" />
      <div role="dialog" aria-modal="true" data-testid="modal" hidden />
    </div>
  );
}

const makeHandlers = (): ShortcutHandlers => ({
  onNewTerminal: vi.fn(),
  onClosePane: vi.fn(),
  onSwitchServer: vi.fn(),
  onToggleFiles: vi.fn(),
  onToggleLogViewer: vi.fn(),
  onCloseOverlay: vi.fn(),
});

describe("useGlobalShortcuts", () => {
  it("calls the matching handler and prevents the default", () => {
    const h = makeHandlers();
    render(<Host handlers={h} />);
    const notCancelled = fireEvent.keyDown(document.body, { key: "T", ctrlKey: true, shiftKey: true });
    expect(h.onNewTerminal).toHaveBeenCalledTimes(1);
    expect(notCancelled).toBe(false);
    fireEvent.keyDown(document.body, { key: "W", ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(document.body, { key: "F", ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(document.body, { key: "L", ctrlKey: true, shiftKey: true });
    expect(h.onClosePane).toHaveBeenCalledTimes(1);
    expect(h.onToggleFiles).toHaveBeenCalledTimes(1);
    expect(h.onToggleLogViewer).toHaveBeenCalledTimes(1);
  });

  it("switches server by Ctrl+digit", () => {
    const h = makeHandlers();
    render(<Host handlers={h} />);
    fireEvent.keyDown(document.body, { key: "3", ctrlKey: true });
    expect(h.onSwitchServer).toHaveBeenCalledWith(2);
  });

  it("ignores Ctrl+digit while typing in an input but accepts Ctrl+Shift combos", () => {
    const h = makeHandlers();
    const { getByLabelText } = render(<Host handlers={h} />);
    const input = getByLabelText("입력");
    fireEvent.keyDown(input, { key: "2", ctrlKey: true });
    expect(h.onSwitchServer).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "T", ctrlKey: true, shiftKey: true });
    expect(h.onNewTerminal).toHaveBeenCalledTimes(1);
  });

  it("closes the overlay with Esc only when an overlay is open", () => {
    const h = makeHandlers();
    const { rerender } = render(<Host handlers={h} overlayOpen={false} />);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(h.onCloseOverlay).not.toHaveBeenCalled();
    rerender(<Host handlers={h} overlayOpen />);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(h.onCloseOverlay).toHaveBeenCalledTimes(1);
  });

  it("does nothing while a modal is open", () => {
    const h = makeHandlers();
    const { getByTestId } = render(<Host handlers={h} overlayOpen />);
    getByTestId("modal").hidden = false;
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.keyDown(document.body, { key: "T", ctrlKey: true, shiftKey: true });
    expect(h.onCloseOverlay).not.toHaveBeenCalled();
    expect(h.onNewTerminal).not.toHaveBeenCalled();
  });

  it("skips events already handled (defaultPrevented)", () => {
    const h = makeHandlers();
    render(<Host handlers={h} overlayOpen />);
    document.addEventListener("keydown", (e) => e.preventDefault(), { capture: true, once: true });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(h.onCloseOverlay).not.toHaveBeenCalled();
  });
});
