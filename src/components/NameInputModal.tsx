import { useRef, useState, type FormEvent } from "react";
import { useModalBehavior } from "../hooks/useModalBehavior";
import { validateEntryName, type NameCheckOptions } from "../lib/fileNames";

interface Props {
  title: string;
  label: string;
  initialValue?: string;
  submitLabel: string;
  existingNames: readonly string[];
  checkOptions?: NameCheckOptions;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}

export function NameInputModal({
  title,
  label,
  initialValue = "",
  submitLabel,
  existingNames,
  checkOptions,
  onSubmit,
  onCancel,
}: Props) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  const modalRef = useRef<HTMLFormElement>(null);
  const { onBackdropClick } = useModalBehavior(modalRef, onCancel, {
    dirty: value !== initialValue,
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const problem = validateEntryName(value, existingNames, checkOptions);
    if (problem) {
      setError(problem);
      return;
    }
    onSubmit(value.trim());
  };

  return (
    <div className="modal-backdrop" onClick={onBackdropClick}>
      <form
        ref={modalRef}
        className="modal"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        style={{ width: "380px" }}
      >
        <h3>{title}</h3>
        <div className="form-grid">
          <div className="form-field">
            <label htmlFor="name-input">{label}</label>
            <input
              id="name-input"
              data-autofocus
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setError(null);
              }}
              autoComplete="off"
              spellCheck={false}
            />
            {error && (
              <div className="form-error" role="alert">
                {error}
              </div>
            )}
          </div>
        </div>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onCancel}>
            취소
          </button>
          <button type="submit" className="btn primary">
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
