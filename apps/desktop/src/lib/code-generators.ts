import type { Tab } from "@apiark/types";

/** Clean up a GraphQL JSON body: collapse \r\n and consecutive whitespace in the query string */
function cleanGraphQLBody(body: string): string {
  try {
    const parsed = JSON.parse(body);
    if (typeof parsed.query === "string") {
      parsed.query = parsed.query
        .replace(/\r\n/g, " ")
        .replace(/\n/g, " ")
        .replace(/\s{2,}/g, " ")
        .trim();
      return JSON.stringify(parsed, null, 2);
    }
  } catch {
    // not valid JSON, return as-is
  }
  return body;
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function generateCurl(tab: Tab): string {
  const method = tab.method || "GET";
  const url = tab.url || "";
  const parts = [`curl -X ${method}`, shellSingleQuote(url)];

  for (const h of tab.headers ?? []) {
    if (h.key.trim() && h.enabled) {
      parts.push(`-H ${shellSingleQuote(`${h.key}: ${h.value}`)}`);
    }
  }

  const auth = tab.auth;
  if (auth?.type === "bearer" && auth.token) {
    parts.push(`-H ${shellSingleQuote(`Authorization: Bearer ${auth.token}`)}`);
  } else if (auth?.type === "basic") {
    parts.push(`-u ${shellSingleQuote(`${auth.username}:${auth.password}`)}`);
  } else if (auth?.type === "api-key" && auth.addTo === "header" && auth.key) {
    parts.push(`-H ${shellSingleQuote(`${auth.key}: ${auth.value}`)}`);
  }

  const body = tab.body;
  if (body && body.type !== "none") {
    if (body.type === "form-data") {
      for (const field of body.formData ?? []) {
        if (!field.enabled || !field.key.trim()) continue;
        parts.push(`-F ${shellSingleQuote(`${field.key}=${field.value}`)}`);
      }
    } else if (body.type === "urlencoded") {
      const pairs = (body.formData ?? [])
        .filter((f) => f.enabled && f.key.trim())
        .map((f) => `${encodeURIComponent(f.key)}=${encodeURIComponent(f.value)}`);
      if (pairs.length > 0) {
        parts.push(`-d ${shellSingleQuote(pairs.join("&"))}`);
      } else if (body.content.trim()) {
        parts.push(`-d ${shellSingleQuote(body.content)}`);
      }
    } else if (body.content.trim()) {
      const content = body.type === "json" ? cleanGraphQLBody(body.content) : body.content;
      parts.push(`-d ${shellSingleQuote(content)}`);
    }
  }

  return parts.join(" \\\n  ");
}

export function generateJsFetch(tab: Tab): string {
  // URL already contains query params (synced from Params tab)
  const url = tab.url;

  const headers: Record<string, string> = {};
  for (const h of tab.headers) {
    if (h.key.trim() && h.enabled) {
      headers[h.key] = h.value;
    }
  }

  if (tab.auth.type === "bearer") {
    headers["Authorization"] = `Bearer ${tab.auth.token}`;
  } else if (tab.auth.type === "basic") {
    headers["Authorization"] = `Basic ${btoa(`${tab.auth.username}:${tab.auth.password}`)}`;
  } else if (tab.auth.type === "api-key" && tab.auth.addTo === "header") {
    headers[tab.auth.key] = tab.auth.value;
  }

  const hasHeaders = Object.keys(headers).length > 0;
  const hasBody = tab.body.type !== "none" && tab.body.content.trim();

  const options: string[] = [];
  options.push(`  method: "${tab.method}",`);

  if (hasHeaders) {
    options.push(`  headers: ${JSON.stringify(headers, null, 4).replace(/\n/g, "\n  ")},`);
  }

  if (hasBody) {
    if (tab.body.type === "json") {
      const content = cleanGraphQLBody(tab.body.content).trim();
      options.push(`  body: JSON.stringify(${content}),`);
    } else {
      options.push(`  body: ${JSON.stringify(tab.body.content)},`);
    }
  }

  const lines = [
    `const response = await fetch("${url}", {`,
    ...options,
    `});`,
    ``,
    `const data = await response.json();`,
    `console.log(data);`,
  ];

  return lines.join("\n");
}

export function generatePythonRequests(tab: Tab): string {
  const headers: Record<string, string> = {};
  for (const h of tab.headers) {
    if (h.key.trim() && h.enabled) {
      headers[h.key] = h.value;
    }
  }

  if (tab.auth.type === "bearer") {
    headers["Authorization"] = `Bearer ${tab.auth.token}`;
  } else if (tab.auth.type === "api-key" && tab.auth.addTo === "header") {
    headers[tab.auth.key] = tab.auth.value;
  }

  const lines = ["import requests", ""];

  // URL already contains query params (synced from Params tab)
  lines.push(`url = "${tab.url}"`);

  if (Object.keys(headers).length > 0) {
    lines.push(`headers = ${pythonDict(headers)}`);
  }

  const hasBody = tab.body.type !== "none" && tab.body.content.trim();
  if (hasBody) {
    if (tab.body.type === "json") {
      const content = cleanGraphQLBody(tab.body.content).trim();
      lines.push(`json_data = ${content}`);
    } else {
      lines.push(`data = ${JSON.stringify(tab.body.content)}`);
    }
  }

  // Build the request call
  const args = [`url`];
  if (Object.keys(headers).length > 0) args.push("headers=headers");
  if (hasBody) {
    args.push(tab.body.type === "json" ? "json=json_data" : "data=data");
  }
  if (tab.auth.type === "basic") {
    args.push(`auth=("${tab.auth.username}", "${tab.auth.password}")`);
  }

  lines.push("");
  lines.push(`response = requests.${tab.method.toLowerCase()}(${args.join(", ")})`);
  lines.push(`print(response.status_code)`);
  lines.push(`print(response.json())`);

  return lines.join("\n");
}

function pythonDict(obj: Record<string, string>): string {
  const entries = Object.entries(obj).map(([k, v]) => `    "${k}": "${v}"`);
  return `{\n${entries.join(",\n")}\n}`;
}
