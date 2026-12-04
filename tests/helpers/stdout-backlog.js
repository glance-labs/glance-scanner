// Preload (node -r): make stdout look like it has queued bytes, as a slow pipe does.
Object.defineProperty(process.stdout, 'writableLength', { value: 1 });
