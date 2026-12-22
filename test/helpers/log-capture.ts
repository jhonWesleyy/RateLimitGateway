/** In-memory log destination, so tests can assert on what would be written. */
export function createLogCapture() {
  const lines: string[] = [];
  return {
    stream: {
      write(line: string): void {
        lines.push(line);
      },
    },
    text: (): string => lines.join(''),
    entries: (): Record<string, unknown>[] =>
      lines.map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}
