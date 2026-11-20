# 独立局域网分支 192.168.9.22

分支：`codex/server-192-168-9-22`。插件基于正式 1.7.93，分支版本为 1.7.93.1；桌面版本 2.1.36，服务端逻辑保持 1.6.49。

新归档：`artifacts/branches/192.168.9.22/archive/`。普通翻译、AI、客户资料和聊天同步默认均为 `http://192.168.9.22:8999`；令牌从同目录未跟踪的 `.env` 中读取，不写入本配方。生成的插件和服务部署包已配置该令牌。

重建入口（仓库根目录）：

```sh
python3 deployments/lan-192-168-9-22/prepare.py
python3 deployments/lan-192-168-9-22/build-desktop.py
python3 deployments/lan-192-168-9-22/run-tests.py
python3 deployments/lan-192-168-9-22/verify.py
```

`prepare.py` 拒绝覆盖已生成的包；重新发布使用独立新目录。桌面打包复用本机 Cargo 缓存，临时同步分支插件与平台代理引擎，并在 finally 中逐文件恢复原始资源。主线正式归档不变。

服务包包含独立 `.env`、干净 runtime 配置和部署代码，不包含数据库、旧客户信息、聊天、日志、旧备份或上游 API Key。启动前按包内说明配置上游模型 Key。旧浏览器中用户已保存的自定义连接按原逻辑保留，分支默认值用于全新配置；已有配置需在插件连接设置中切换到新服务。
