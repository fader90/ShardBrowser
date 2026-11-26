import { useEffect } from "react";
import { Topbar } from "../../shared/ui/Topbar";
import { usePsAccount } from "../../entities/proxyshard";
import { PsApiKeyCard } from "../../features/proxyshard";
import { PsAccountMetrics } from "../../widgets/ProxyShard/PsAccountMetrics";
import { PsToolbar } from "../../widgets/ProxyShard/PsToolbar";
import { PsManagementPanels } from "../../widgets/ProxyShard/PsManagementPanels";

export function ProxyShardPage() {
  const init = usePsAccount((s) => s.init);
  useEffect(() => { init(); }, [init]);

  return (
    <section className="ps-page flex flex-col">
      <Topbar title="ProxyShard" actions={<PsToolbar />} />
      <PsAccountMetrics />

      {/* API key — kept first so it's always on view. */}
      <PsApiKeyCard />

      <PsManagementPanels />
    </section>
  );
}
