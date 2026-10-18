# 1.6.15 配置空白与普通翻译502修复说明

## 已确认的远程状态

远程1.6.14的业务配置和模型文件热加载均返回 stale:true。管理台业务区返回六个空对象，普通翻译实际按 Google 免费服务且没有兜底运行。复测中西双向和英西请求均失败，不属于只有中文方向失败。

代理 configured:true / valid:true 只表示设置存在且格式有效，不表示 Google 出口可达。旧代码隐藏了全部上游原因，仅返回统一502；仅凭旧版日志无法确定是上游HTTP拒绝、非JSON响应、超时或代理连接错误。旧版Gemini模型列表/生成曾成功，并不能证明同一出口可访问Google免费翻译。

## 默认值与文件覆盖

- 新版通过镜像内 runtime-defaults.json 显示完整语言、TTS、选择器和提示词默认值。该文件不包含凭证。
- config/runtime.json 是管理员覆盖，不要求每项填写。缺少覆盖时显示缺省值；模型字段缺少时继续跟随 .env，不强行替换供应商模型。
- 点击“补齐缺失默认值并保存”后才会把缺失业务字段写入 config/runtime.json，已有值优先。
- 文件加载异常时保留有效快照并显示错误，不用默认值静默覆盖无法读取的原文件。JSON模式显示的是实际有效文件覆盖，不把显示用默认值伪装成已保存数据。

## 远程升级与诊断

1. 备份原部署目录的 .env 和 config/runtime.json，更新代码、新增 runtime-defaults.json、scripts/check-config.mjs、Dockerfile、package.json 和 package-lock.json。保留Compose项目名、工作空间和永久数据库卷。
2. 在原目录执行 `docker compose up -d --build`；`/health`应返回1.6.15。
3. 执行 `docker compose exec liaoyi-cache node scripts/check-config.mjs`。输出只有文件路径、UID/GID、权限、错误分类和字段名，不输出密钥/代理内容。根据输出修正挂载路径、JSON格式或容器运行用户的读取权限，不要用空配置覆盖原文件。
4. 刷新管理台，确认配置异常提示消失后再补齐默认值；在普通翻译分区点击“测试中文 → 西语”“测试西语 → 中文”。测试用示例文字调用已保存的配置。
5. 如仍失败，检查 `docker compose logs --tail=100 liaoyi-cache` 中 translation_provider_failed 的 provider、reason、upstreamStatus 和 networkCode：HTTP429通常需要处理上游限流，网络/超时需要检查代理连通性及Google域名出口。错误响应不含上游正文或URL。

Google不可用时可以明确选择Gemini/Groq/智谱作为主服务或兜底，并选择实际可用模型、保存后测试；不会因为已经填写密钥而自动启用付费服务。

本地代码修复与模拟上游验证不等于远程机器已升级。当前未提供服务器SSH访问，远程文件原始错误和代理出口状态仍需通过上述服务器诊断确认。
