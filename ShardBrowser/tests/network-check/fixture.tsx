import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@proxyshard/shardx-ui-kit";
import { InlineEditor } from "../../src/features/manage-profiles/ui/InlineEditor";
import { ProxyEditor } from "../../src/features/manage-proxies/ui/ProxyEditor";
import { ProxyBulkImporter } from "../../src/features/manage-proxies/ui/ProxyBulkImporter";
import { defaultForm, fromStored } from "../../src/entities/profile/model/form";
import { useLang } from "../../src/shared/i18n";
import type { ProxyEntry } from "../../src/entities/proxy";
import "../../src/app/styles/index.css";
import "../../src/app/styles/app.css";
import "flag-icons/css/flag-icons.min.css";

const entry = (host: string, id = host): ProxyEntry => ({
  id, host, port: 1080, name: host, kind: "socks5", username: "user",
  password: "pass", country: "", notes: "",
});
const proxies = [entry("proxy.example"), entry("slow.example"), entry("fail.example")];
const fixture = window as any;
fixture.calls = [];
fixture.pending = [];
fixture.timezoneDefaults = { fresh: defaultForm().timezone, legacy: fromStored({}).timezone };
fixture.__TAURI_INTERNALS__ = {
  async invoke(command: string, args: any = {}) {
    fixture.calls.push({ command, args });
    switch (command) {
      case "network_check":
        if (args.entry?.host === "slow.example") {
          return new Promise((resolve) => fixture.pending.push(resolve));
        }
        await new Promise((resolve) => setTimeout(resolve, 80));
        if (args.entry?.host === "fail.example") throw "Proxy authentication failed";
        return { ip: args.entry ? "203.0.113.42" : "198.51.100.9", latency_ms: 42, country_code: "US" };
      case "proxy_bulk_parse":
        return args.text.split("\n").filter((s: string) => s.includes(":"))
          .map((s: string, i: number) => ({ ...entry(s.split(":")[0], `parsed-${i}`), kind: args.kind }));
      case "proxy_full_test":
        return { ip: "203.0.113.42", tcp_ms: 55, udp_ms: 33, country_code: "US", geo_error: null };
      case "host_screen": return [1920, 1080];
      case "gpu_caps": case "gpu_caps_compat": return {};
      case "extension_list": case "profile_list": case "fingerprint_list": return [];
      case "proxy_list": return proxies;
      case "proxy_bulk_save": return args.entries.length;
      default: throw new Error(`Unexpected fixture IPC: ${command}`);
    }
  },
};
useLang.getState().setLang("zh");

function Fixture() {
  const [view, setView] = useState("profile");
  const [draft, setDraft] = useState(defaultForm);
  return <ThemeProvider><nav className="flex gap-4 p-4">
    {["profile", "editor", "bulk"].map((v) => <button key={v} onClick={() => setView(v)}>{v}</button>)}
  </nav><main className="p-4">
    {view === "profile" && <InlineEditor draft={draft} setDraft={setDraft} proxies={proxies} fingerprints={[]} onSave={() => {}} onCancel={() => {}} />}
    {view === "editor" && <ProxyEditor initial={entry("proxy.example")} onClose={() => setView("profile")} />}
    {view === "bulk" && <ProxyBulkImporter onClose={() => setView("profile")} />}
  </main></ThemeProvider>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><Fixture /></React.StrictMode>);
