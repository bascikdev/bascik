const DISMISSED_KEY = "bascik-studio-connect-dismissed";
/** Shown when the studio's server does not answer: a placeholder, said as one. */
const PLACEHOLDER = "bascik-studio mcp <your project folder>";

const byId = <T extends HTMLElement>(element: HTMLElement | null): T => {
  if (!element) throw new Error("studio-connect: a part of it is missing.");
  return element as T;
};
const connect = byId<HTMLElement>(document.getElementById("connect"));
const claude = byId<HTMLElement>(document.getElementById("connect-claude"));
const command = byId<HTMLElement>(document.getElementById("connect-command"));
const dismiss = byId<HTMLButtonElement>(
  document.getElementById("connect-dismiss"),
);

function show(mcp: string): void {
  claude.textContent = `claude mcp add bascik-studio -- ${mcp}`;
  command.textContent = mcp;
  connect.hidden = false;
}

async function load(): Promise<void> {
  try {
    const response = await fetch("/api/agent");
    const data = (await response.json()) as { mcp?: unknown };
    if (!response.ok || typeof data.mcp !== "string") throw new Error();
    show(data.mcp);
  } catch {
    show(PLACEHOLDER);
  }
}

dismiss.addEventListener("click", () => {
  connect.hidden = true;
  localStorage.setItem(DISMISSED_KEY, "yes");
});

if (localStorage.getItem(DISMISSED_KEY) === null) void load();
