// BoardTransport 抽象层：v0.1 走本地安全 HTTP（Token + 同源 Origin），v0.2 切 Tauri 2 仅替换此文件为 invoke()

function extractSessionToken() {
  const hash = window.location.hash || "";
  const match = hash.match(/token=([a-f0-9]+)/i);
  if (match) {
    const token = match[1];
    // 存入 sessionStorage 供页面刷新复用，并立即从地址栏擦除 fragment
    try { sessionStorage.setItem("sightline_token", token); } catch {}
    const cleanUrl = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(null, "", cleanUrl);
    return token;
  }
  try {
    return sessionStorage.getItem("sightline_token") || "";
  } catch {
    return "";
  }
}

export function createHttpTransport() {
  const token = extractSessionToken();

  async function request(path, init = {}) {
    const headers = {
      ...(init.headers || {}),
      "X-Sightline-Token": token,
    };
    const res = await fetch(path, { ...init, headers, cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  return {
    async listLocalPorts() {
      const data = await request("/api/ports");
      return data.ports || [];
    },
    async listAuthProfiles() {
      const data = await request("/api/auth");
      return data.profiles || [];
    },
    async listRuns(limit = 40) {
      const data = await request(`/api/runs?limit=${limit}`);
      return data.runs || [];
    },
    async getRun(runId) {
      return request(`/api/runs/${encodeURIComponent(runId)}`);
    },
    async getBatch(batchId) {
      return request(`/api/batches/${encodeURIComponent(batchId)}`);
    },
    async compareRuns(beforeRunId, afterRunId) {
      const qs = new URLSearchParams({ before: beforeRunId, after: afterRunId });
      return request(`/api/compare?${qs.toString()}`);
    },
    async exportRunHtml(runId) {
      const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/export`, {
        headers: { "X-Sightline-Token": token },
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.text();
    },
    async triggerAudit(payload) {
      return request("/api/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    },
    async triggerBatchAudit(payload) {
      return request("/api/batches", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    },
  };
}
