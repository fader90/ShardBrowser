(function () {
  "use strict";
  const marker = "shardx.webAssistant.deploymentDefaults.v1";
  const voiceMarker = "shardx.webAssistant.voiceDefaults.v1";
  const keys = {
    translation: "shardx.webAssistant.translationServiceConfig.v1",
    ai: "aiConfig",
    sync: "shardx.sync.connection.v1",
    voice: "shardx.webAssistant.ttsConfig.v2",
    profiles: "shardx.webAssistant.ttsProfiles.v1",
    authority: "niuniu.connection.authority.v2",
  };
  let ready = false;
  let pending;
  const object = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const origin = value => String(value || "").trim().replace(/\/+$/, "");

  async function apply() {
    const profile = globalThis.NIUNIU_DEPLOYMENT;
    if (!profile?.revision) { ready = true; return; }
    const storage = globalThis.chrome?.storage?.local;
    if (!storage?.get || !storage?.set) throw new Error("本地连接配置尚未保存：扩展存储不可用。");
    const saved = await new Promise((resolve, reject) => {
      storage.get([marker, voiceMarker, ...Object.values(keys)], result => {
        const error = globalThis.chrome?.runtime?.lastError;
        error ? reject(new Error(error.message)) : resolve(result || {});
      });
    });
    const connectionsReady = saved[marker] === profile.revision;
    const voiceReady = !profile.voiceRevision || saved[voiceMarker] === profile.voiceRevision;
    if (connectionsReady && voiceReady) { ready = true; return; }
    const previous = Object.fromEntries(Object.values(keys).filter(key => saved[key] !== undefined).map(key => [key, saved[key]]));
    const translation = object(saved[keys.translation]), ai = object(saved[keys.ai]);
    const sync = object(saved[keys.sync]), voice = object(saved[keys.voice]);
    const profiles = object(saved[keys.profiles]);
    const token = (url, currentUrl, currentToken) => origin(url) === origin(currentUrl) && currentToken
      ? String(currentToken) : profile.token;
    const voiceBase = {...object(profiles[profile.ttsProvider]), ...(voice.provider === profile.ttsProvider ? voice : {})};
    const legacyLockedVoice = Boolean(voiceBase.fixedVoice)
      && String(voiceBase.voice || "") === String(voiceBase.fixedVoice || "");
    const nextVoice = {
      ...voiceBase, configVersion: 2, requestMode: profile.ttsMode, provider: profile.ttsProvider,
      endpoint: globalThis.ShardXVoxCpm2.DEFAULT_ENDPOINT,
      dockerUrl: profile.ttsUrl,
      dockerToken: token(profile.ttsUrl, voiceBase.dockerUrl, voiceBase.dockerToken),
      // Replace the old default only when it was actually locked; otherwise
      // preserve a user's explicit selection and let the service supply defaults.
      voice: legacyLockedVoice || !voiceBase.voice ? profile.ttsVoice : voiceBase.voice,
      fixedVoice: "",
      fixedVoiceName: "",
      selectableVoices: true,
      fixedSpeed: null,
      vox: globalThis.ShardXVoxCpm2.normalize({
        ...voiceBase.vox,
        ...(legacyLockedVoice && Number(voiceBase.vox?.speed) === 0.8 ? {speed: 1.2} : {}),
      }),
    };
    const updates = {
        ["shardx.webAssistant.deploymentBackup.v1:" + profile.revision]: previous,
        [keys.translation]: {...translation, requestMode: "docker", dockerUrl: profile.translationUrl,
          dockerToken: token(profile.translationUrl, translation.dockerUrl, translation.dockerToken)},
        [keys.ai]: {...ai, requestMode: "docker", aiDockerUrl: profile.aiUrl,
          aiDockerToken: token(profile.aiUrl, ai.aiDockerUrl, ai.aiDockerToken), dockerDefaultsVersion: 2},
        [keys.sync]: {...sync, enabled: sync.enabled !== false, url: profile.syncUrl,
          token: token(profile.syncUrl, sync.url, sync.token)},
        [keys.voice]: nextVoice,
        [keys.profiles]: {...profiles, ...(voice.provider ? {[voice.provider]: voice} : {}), [profile.ttsProvider]: nextVoice},
        [keys.authority]: null,
        [marker]: profile.revision,
    };
    if (connectionsReady) {
      for (const key of Object.keys(updates)) delete updates[key];
      Object.assign(updates, {
        ["shardx.webAssistant.voiceBackup.v1:" + profile.voiceRevision]: {
          [keys.voice]: saved[keys.voice], [keys.profiles]: saved[keys.profiles],
        },
        [keys.voice]: nextVoice,
        [keys.profiles]: {...profiles, [profile.ttsProvider]: nextVoice},
      });
    }
    if (profile.voiceRevision) updates[voiceMarker] = profile.voiceRevision;
    await new Promise((resolve, reject) => {
      storage.set(updates, () => {
        const error = globalThis.chrome?.runtime?.lastError;
        error ? reject(new Error(error.message)) : resolve();
      });
    });
    ready = true;
  }

  globalThis.ShardXDeploymentDefaults = Object.freeze({
    get ready() { return ready; },
    ensure() {
      if (!pending) pending = apply().catch(error => { pending = null; throw error; });
      return pending;
    },
  });
})();
