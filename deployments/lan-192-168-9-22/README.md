# 192.168.9.22 正式发布配方

当前正式版：桌面2.1.40、插件1.7.93.3、完整服务1.6.50（模式B，含npm下载修复）。

正式目录：`artifacts/branches/192.168.9.22/archive/`。发布清单与最新下载入口见该目录README.md、RELEASE.json；仅保留最新完整包。

模式B：普通翻译/AI=http://192.168.9.22:18999；资料/聊天=https://fjniu.88honpay.com。
容器/项目niuniu-lan-192-168-9-22-18999，服务键niuniu-lan-18999，宿主18999→容器8787。
服务完整包预置WORKSPACE_ID=default与/app/ws-docker-niuniu-192-168-9-22-18999/data；升级时保留目标机器现有配置及数据路径。

校验正式交付（不连接远程服务、不修改用户配置）：
```sh
python3 deployments/lan-192-168-9-22/verify.py
```

历史构建脚本含原发布时的固定版本/输出路径，不作为当前发布入口，也不要直接重跑覆盖正式目录。当前发行包的来源和嵌入文件由BUILD-PROVENANCE记录；修改业务代码须生成新版本独立输出并先验证再发布。
主线artifacts/archive/current不变。
