import { useState, type DragEvent, type ReactNode } from 'react';

type FileDropzoneProps = {
  accept: string;
  onFilesSelected: (files: FileList) => void;
  children: ReactNode;
  multiple?: boolean;
  disabled?: boolean;
  className?: string;
  draggingClassName?: string;
};

export function FileDropzone({
  accept,
  onFilesSelected,
  children,
  multiple = false,
  disabled = false,
  className = '',
  draggingClassName = 'border-sage-500 bg-sage-50',
}: FileDropzoneProps) {
  const [dragging, setDragging] = useState(false);

  function handleDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setDragging(false);
    if (!disabled && event.dataTransfer.files.length > 0) {
      onFilesSelected(event.dataTransfer.files);
    }
  }

  return (
    <label
      onDragEnter={(event) => {
        event.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragLeave={(event) => {
        const nextTarget = event.relatedTarget;
        if (!(nextTarget instanceof Node) || !event.currentTarget.contains(nextTarget)) {
          setDragging(false);
        }
      }}
      onDrop={handleDrop}
      className={`${className} ${!disabled && dragging ? draggingClassName : ''}`.trim()}
    >
      {children}
      <input
        type="file"
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        onChange={(event) => {
          if (event.currentTarget.files?.length) onFilesSelected(event.currentTarget.files);
          event.currentTarget.value = '';
        }}
        className="sr-only"
      />
    </label>
  );
}
