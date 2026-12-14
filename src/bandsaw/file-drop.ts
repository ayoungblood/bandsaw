/** Wires the Open… button and its file input, plus drag-and-drop anywhere on the window. */
export function mountFileDrop(root: HTMLElement, button: HTMLButtonElement, input: HTMLInputElement, onfile: (file: File) => void): void {
  let depth = 0;
  let overlay: HTMLElement | null = null;

  const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
  const showOverlay = (on: boolean) => {
    if (on && !overlay) {
      overlay = document.createElement('div');
      overlay.className = 'overlay';
      overlay.innerHTML = '<span>Drop an audio or zip file to open it</span>';
      root.append(overlay);
    } else if (!on) {
      overlay?.remove();
      overlay = null;
    }
  };

  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    depth++;
    showOverlay(true);
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) showOverlay(false);
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); // required to allow dropping
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    showOverlay(false);
    const file = e.dataTransfer?.files[0];
    if (file) onfile(file);
  });

  button.addEventListener('mousedown', (e) => e.preventDefault()); // keep Space from re-activating the button
  button.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    input.value = ''; // allow re-picking the same file
    if (file) onfile(file);
  });
}
