(function () {
  "use strict";

  const MP3_SAMPLE_RATES = new Set([8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000]);

  function chunkId(bytes, offset) {
    return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
  }

  function asBytes(value) {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    throw new Error("音频数据不是有效的字节数组。");
  }

  function readWavPcm(value) {
    const bytes = asBytes(value);
    if (bytes.length < 44 || chunkId(bytes, 0) !== "RIFF" || chunkId(bytes, 8) !== "WAVE") {
      throw new Error("Gemini 返回的不是有效 WAV 音频。");
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let formatOffset = -1;
    let formatSize = 0;
    let dataOffset = -1;
    let dataSize = 0;
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const size = view.getUint32(offset + 4, true);
      const next = offset + 8 + size + (size & 1);
      if (next > bytes.length) throw new Error("WAV 音频块超出文件范围。");
      if (chunkId(bytes, offset) === "fmt ") {
        formatOffset = offset + 8;
        formatSize = size;
      } else if (chunkId(bytes, offset) === "data") {
        dataOffset = offset + 8;
        dataSize = size;
      }
      offset = next;
    }

    if (formatOffset < 0 || formatSize < 16 || dataOffset < 0 || dataSize < 2) {
      throw new Error("WAV 音频缺少 PCM 格式或数据块。");
    }
    const audioFormat = view.getUint16(formatOffset, true);
    const channels = view.getUint16(formatOffset + 2, true);
    const sampleRate = view.getUint32(formatOffset + 4, true);
    const bitsPerSample = view.getUint16(formatOffset + 14, true);
    if (audioFormat !== 1 || (channels !== 1 && channels !== 2) || bitsPerSample !== 16) {
      throw new Error("当前只支持 16 位单声道或双声道 PCM WAV 转 MP3。");
    }
    if (!MP3_SAMPLE_RATES.has(sampleRate)) {
      throw new Error(`WAV 采样率 ${sampleRate} Hz 暂不支持 MP3 转码。`);
    }

    const bytesPerFrame = channels * 2;
    const frameCount = Math.floor(dataSize / bytesPerFrame);
    const samples = new Int16Array(frameCount * channels);
    for (let index = 0; index < samples.length; index += 1) {
      samples[index] = view.getInt16(dataOffset + index * 2, true);
    }
    return { channels, sampleRate, samples };
  }

  function appendEncoded(chunks, encoded) {
    if (encoded && encoded.length) chunks.push(encoded);
  }

  function concatChunks(chunks) {
    const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
    const output = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength), offset);
      offset += chunk.byteLength;
    }
    return output;
  }

  function wavToMp3(value, bitrate = 128) {
    const wav = readWavPcm(value);
    const encoderClass = globalThis.lamejs?.Mp3Encoder;
    if (typeof encoderClass !== "function") {
      throw new Error("MP3 编码器尚未加载，请重新加载扩展后重试。");
    }

    const encoder = new encoderClass(wav.channels, wav.sampleRate, bitrate);
    const chunks = [];
    const blockSize = 1152;
    if (wav.channels === 1) {
      for (let offset = 0; offset < wav.samples.length; offset += blockSize) {
        appendEncoded(chunks, encoder.encodeBuffer(wav.samples.subarray(offset, offset + blockSize)));
      }
    } else {
      const frameCount = wav.samples.length / 2;
      const left = new Int16Array(frameCount);
      const right = new Int16Array(frameCount);
      for (let index = 0; index < frameCount; index += 1) {
        left[index] = wav.samples[index * 2];
        right[index] = wav.samples[index * 2 + 1];
      }
      for (let offset = 0; offset < frameCount; offset += blockSize) {
        appendEncoded(chunks, encoder.encodeBuffer(
          left.subarray(offset, offset + blockSize),
          right.subarray(offset, offset + blockSize),
        ));
      }
    }
    appendEncoded(chunks, encoder.flush());
    const output = concatChunks(chunks);
    if (output.length < 4 || !(output[0] === 0x49 && output[1] === 0x44 && output[2] === 0x33)
      && !(output[0] === 0xff && (output[1] & 0xe0) === 0xe0)) {
      throw new Error("WAV 转 MP3 未返回有效音频。");
    }
    return output;
  }

  globalThis.ShardXAudioCodec = { wavToMp3 };
})();
