# 共享原项目编译缓存

单窗口工作区默认复用相邻原项目 `ShardX/ShardBrowser/src-tauri/target`，只共享可再生的 Rust 编译缓存。源码、前端构建目录、插件打包输入、实验内核和用户档案仍相互隔离。

`npm run dev`、`npm run tauri`、`npm run build` 和打包脚本会自动检查缓存。首次迁移已有本地缓存时，工具要求显式指定一个不存在的备份目录；它先移动旧目录再创建链接，不自动删除任何缓存。Cargo 自身的锁负责共享目录的编译互斥。不同源码、功能、目标平台及编译参数仍由 Cargo 指纹判断是否重编译；共享不等于免编译。

```sh
cd /Users/macbock/Downloads/ShardBrowser-single-window/ShardBrowser
node scripts/shared-build-cache.mjs --ensure \
  --source /Users/macbock/Downloads/ShardX/ShardBrowser \
  --backup /Users/macbock/Downloads/ShardBrowser-single-window/artifacts/local-target-before-sharing
npm run cache:ensure
```

迁移前应停止使用相关目录的编译任务。清理旧缓存前应单独保存并校验其中的 `bundle` 交付包；不要删除报告、实验档案、原项目缓存或指纹数据。回退时移除当前工作区的缓存链接并将备份移回；旧缓存已清理时，移除链接后可由 Cargo 重建本地缓存，旧编译字节不再可恢复。

`SHARDX_BUILD_CACHE_SOURCE` 可以指定其他原项目的 `ShardBrowser` 目录。显式 `CARGO_TARGET_DIR` 优先，不被本工具改写。没有相邻原项目的 CI/独立环境保持本地目录；显式来源缺失、目录重叠或链接指向未知位置时会报错，不覆盖已有目录。

共享目录里的根二进制和中间资源是编译产物，不应直接作为某个分支的正式交付。打包脚本重新构建当前分支，并将带独立应用标识的预览包及输入记录保存到单窗口工作区。不要对共享目录执行 `cargo clean`，否则原项目缓存也会被清理。
