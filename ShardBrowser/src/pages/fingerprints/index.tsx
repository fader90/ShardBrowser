import { useEffect } from "react";
import { Topbar } from "../../shared/ui/Topbar";
import { useFingerprint } from "../../entities/fingerprint";
import { FingerprintImporter } from "../../features/manage-fingerprints";
import { FingerprintLibrary } from "../../widgets/FingerprintLibrary/FingerprintLibrary";
import { FingerprintToolbar } from "../../widgets/FingerprintLibrary/FingerprintToolbar";
import { useT } from "../../shared/i18n";

export function FingerprintsPage() {
  const t = useT();
  const init = useFingerprint((s) => s.init);
  const reload = useFingerprint((s) => s.reload);
  const importerOpen = useFingerprint((s) => s.importerOpen);
  const setImporterOpen = useFingerprint((s) => s.setImporterOpen);

  useEffect(() => { init(); }, [init]);

  return (
    <section className="flex flex-col">
      <Topbar title={t("fingerprints.title")} actions={<FingerprintToolbar />} />
      <p className="m-0 mb-3.5 text-paragraph-xs text-text-soft-400">
        {t("fingerprints.introPart1")}<strong>{t("fingerprints.gpuWord")}</strong>{t("fingerprints.introPart2")}
      </p>
      <FingerprintLibrary />
      {importerOpen && (
        <FingerprintImporter onClose={() => { setImporterOpen(false); reload(); }} />
      )}
    </section>
  );
}
