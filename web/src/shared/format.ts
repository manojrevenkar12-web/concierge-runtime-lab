export const pct = (x: number, digits = 1) => `${(100 * x).toFixed(digits)}%`;
export const int = (x: number) => Math.round(x).toLocaleString("en-US");
export const usd = (x: number) => (x < 0.01 ? `$${x.toFixed(4)}` : `$${x.toFixed(3)}`);
export const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
export const designColour = (name: string) => (name === "runtime" ? "var(--pine)" : name === "chat_assistant" ? "var(--iris)" : "var(--slate)");
