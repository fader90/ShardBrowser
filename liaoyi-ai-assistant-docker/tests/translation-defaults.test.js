import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRuntimeConfig,validateConfig} from '../runtime-config.js';
import {translateText} from '../translation.js';

const expected={provider:'zhipu',fallbackOrder:['groq','google','gemini'],geminiModel:'gemini-3.1-flash-lite',groqModel:'openai/gpt-oss-20b',zhipuModel:'GLM-4-Flash'};
test('服务端默认值、示例和运行配置使用指定的智谱主服务与兜底',()=>{
  const keys={customer:['showTags','showNote','showStage','showIntent','showSource','showStats','showImportant','floatingEnabled'],translation:['schemaVersion','autoIncoming','translateOnSend','incomingSource','incomingTarget','outgoingSource','outgoingTarget','cacheEnabled','cacheTtlDays','floatingShowTime','floatingTimeZone','floatingFontSize','floatingPosition','inputTranslationMode','inputPrimaryLanguage','inputSecondaryLanguage','inputTertiaryLanguage','inputQuaternaryLanguage'],translationService:['provider','fallbackOrder','geminiModel','groqModel','zhipuModel'],ai:['apiFormat','ttsProvider','ttsModel','ttsVoice','ttsStyle','ttsLanguageCode','ttsFormat','ttsSampleRate','ttsSpeakingRate','ttsPitch','ttsVolumeGainDb','thinkingMode','maxOutputTokens','temperature','sourceLanguage','targetLanguage','outgoingTargetLanguage','inputSelector','outgoingSelector','voiceSelector','rolePrompt','replyPrompt','understandingPrompt','voicePrompt','contextMessageCount','samples','cacheEnabled','cacheTtlDays','remoteCacheEnabled','voiceEnabled','showMessageButtons','autoTranslateIncoming','autoTranslateOutgoing'],session:['floatingEnabled','floatingIncludeSessionInfo'],backup:[]};
  let canonical;
  for(const name of ['runtime-defaults.json','config/runtime.example.json','config/runtime.json']) {
    const config=JSON.parse(fs.readFileSync(new URL('../'+name,import.meta.url),'utf8'));
    validateConfig(config);assert.deepEqual(config.translationService,expected,name);
    const business=Object.fromEntries(Object.entries(keys).map(([section,expectedKeys])=>{
      assert.deepEqual(Object.keys(config[section]),expectedKeys,`${name} ${section} fields`);
      return [section,config[section]];
    }));
    if(canonical)assert.deepEqual(business,canonical,name);else canonical=business;
  }
  const runtime=createRuntimeConfig(new URL('../config/runtime.example.json',import.meta.url),{});
  assert.deepEqual(runtime.effective().config.translationService,expected);
});
test('默认主服务成功只调用智谱；失败严格按智谱、Groq、Google、Gemini尝试',async()=>{
  const runtime={secret:(key,fallback='')=>key.endsWith('_API_KEY') && key!=='GOOGLE_TRANSLATE_API_KEY'?'test-only':fallback};
  const body={text:'SAMPLE',source:'zh-CN',target:'es'},config={translationService:expected};
  let calls=[];
  const request=success=>async(url,options)=>{
    const provider=url.includes('bigmodel')?'zhipu':url.includes('groq')?'groq':'google';
    calls.push(provider);
    if(provider==='zhipu')assert.equal(JSON.parse(options.body).model,'GLM-4-Flash');
    if(provider==='groq')assert.equal(JSON.parse(options.body).model,'openai/gpt-oss-20b');
    return provider===success?{ok:true,json:async()=>({choices:[{message:{content:'Hola'}}]})}:{ok:false,status:503};
  };
  assert.equal(await translateText(body,config,runtime,()=>{throw Error('不应调用Gemini');},request('zhipu')),'Hola');
  assert.deepEqual(calls,['zhipu']);calls=[];
  assert.equal(await translateText(body,config,runtime,async settings=>{
    calls.push('gemini');assert.equal(settings.model,'gemini-3.1-flash-lite');return 'Hola';
  },request('none')),'Hola');
  assert.deepEqual(calls,['zhipu','groq','google','gemini']);
});
