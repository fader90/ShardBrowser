// Isolated local deployment; the existing 8999 service keeps its own package.
globalThis.NIUNIU_DEPLOYMENT = Object.freeze({
  revision:"local-10-0-0-22-9000-v1",
  serviceOrigin:"http://10.0.0.22:9000",
  translationMode:"docker",
  translationUrl:"http://10.0.0.22:9000",
  aiUrl:"http://10.0.0.22:9000",
  syncUrl:"http://10.0.0.22:9000",
  ttsMode:"docker",
  ttsProvider:"voxcpm2",
  ttsUrl:"http://10.0.0.22:9000",
  voiceRevision:"voice-managed-v2",
  ttsVoice:"ABwtehfE4wK9PR1dHBjjhVJGUF",
  ttsVoiceName:"Leo R. Doumanian, MD",
  selectableVoices:true,
  token:"944dac6d-e9b5-40c0-bb21-2b3bb9975b28"
});
