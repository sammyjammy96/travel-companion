// Helper for calling the Anthropic API from inside the artifact.
// Web search is enabled so all data (flights, weather, events, rates) is live.

declare global {
  interface Window {
    claude?: { complete: (prompt: string) => Promise<string> };
  }
}

export async function askClaude(prompt: string, useSearch = true): Promise<string> {
  // Prefer the artifact's built-in completion bridge when no web search is needed —
  // it works even where direct fetch to the API is blocked.
  if (!useSearch && typeof window !== "undefined" && window.claude?.complete) {
    try {
      return await window.claude.complete(prompt);
    } catch {
      /* fall through to direct fetch */
    }
  }
  const body: Record<string, unknown> = {
    model: "claude-sonnet-4-6",
    max_tokens: 1000,
    messages: [{ role: "user", content: prompt }],
  };
  if (useSearch) {
    body.tools = [{ type: "web_search_20250305", name: "web_search" }];
  }
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let detail = "";
    try {
      const err = await res.json();
      detail = err?.error?.message || "";
    } catch { /* non-JSON error body */ }
    throw new Error(`API ${res.status}${detail ? `: ${detail}` : ""}`);
  }
  const data = await res.json();
  const text = (data.content || [])
    .filter((b: any) => b.type === "text")
    .map((b: any) => b.text)
    .join("\n");
  return text;
}

// Extract the first JSON object from a model reply (strips fences / preamble)
export function extractJSON<T>(text: string): T {
  const clean = text.replace(/```json|```/g, "").trim();
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("No JSON found in response");
  return JSON.parse(clean.slice(start, end + 1)) as T;
}

// ---- Persistent storage (claude.ai artifact storage > localStorage > memory) ----
// GitHub Pages serves all of a user's sites from one origin, so namespace our keys.
const PREFIX = "waypoint:";
const mem: Record<string, string> = {};

export async function saveData(key: string, value: unknown) {
  const str = JSON.stringify(value);
  try {
    // @ts-ignore
    if (window.storage) {
      // @ts-ignore
      await window.storage.set(key, str);
      return;
    }
  } catch {
    /* fall through to localStorage */
  }
  try {
    localStorage.setItem(PREFIX + key, str);
    return;
  } catch {
    /* private mode or quota exceeded — fall through to memory */
  }
  mem[key] = str;
}

export async function loadData<T>(key: string): Promise<T | null> {
  try {
    // @ts-ignore
    if (window.storage) {
      // @ts-ignore
      const r = await window.storage.get(key);
      if (r && r.value) return JSON.parse(r.value) as T;
      return null;
    }
  } catch {
    /* storage unavailable — try localStorage */
  }
  try {
    const str = localStorage.getItem(PREFIX + key);
    if (str != null) return JSON.parse(str) as T;
  } catch {
    /* unavailable or corrupt entry — fall through to memory */
  }
  return mem[key] ? (JSON.parse(mem[key]) as T) : null;
}
