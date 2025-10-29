# Batch-Download-Tgz

- 在内网开发时需要从外网导入依赖，一个依赖背后又有多层依赖，手动下载费时费力无法完成。 因此开发此脚本项目用于自动下载依赖及相关依赖。
- 本质是利用npm安装时生成的`package-lock.json`文件中依赖项的地址循环下载。

## 两种使用方式

### 1.根据`package-lock.json`下载所有依赖包的`tgz`文件。

若只有`package.json`文件，可先执行`npm i --package-lock-only`,生成`package-lock.json`文件。

- 将`src/main.ts` 文件中的第三行path改为目标`package-lock.json`文件所在路径。
- 执行`npm run start`命令。
- 控制台提示成功后可看到目录下tgzs文件夹内已下载的依赖文件。

### 2.根据依赖名称下载所有依赖包的`tgz`文件。
- 执行`npm run cli`命令。
- 根据提示输入依赖的名称
- 控制台提示成功后可看到下载完成的目录。


## 批量上传到nexus

- 前提条件
  - 已安装 `Node.js` 和 `npm`。
  - Nexus 中已创建可发布的 `npm` 私有仓库（如 `npm-release`），并启用账号密码认证。

- Windows（推荐）：使用 `upload_nexus.ps1`
  - 令牌认证（推荐）：
    - `powershell -ExecutionPolicy Bypass -File ./upload_nexus.ps1 -Directory ./newtgzs -RegistryUrl http://<nexus-host>:8081/repository/npm-release/ -Token <令牌>`
  - 账号密码认证：
    - `powershell -ExecutionPolicy Bypass -File ./upload_nexus.ps1 -Directory ./newtgzs -RegistryUrl http://<nexus-host>:8081/repository/npm-release/ -Username <账号> -Password <密码>`
  - 说明：脚本会创建临时 `.npmrc`（不污染全局配置），对指定目录下所有 `*.tgz` 执行 `npm publish`。

- Linux/macOS：使用 `batch_upload.sh`
  - 令牌认证（推荐）：
    - `export TARGET_DIR=./newtgzs`
    - `export REGISTRY_URL=http://<nexus-host>:8081/repository/npm-release/`
    - `export NPM_TOKEN=<令牌>`
  - 账号密码认证：
    - `export TARGET_DIR=./newtgzs`
    - `export REGISTRY_URL=http://<nexus-host>:8081/repository/npm-release/`
    - `export NPM_USER=<账号>`
    - `export NPM_PASS=<密码>`
  - 执行：`./batch_upload.sh`
  - 说明：脚本会生成临时 `.npmrc` 并批量执行 `npm publish`。

提示：Nexus 的 npm 仓库为 `hosted` 类型时，应使用仓库的 registry 地址：`http://<nexus-host>:8081/repository/<repo>/`（注意末尾 `/`）。若希望上传到 `raw` 仓库而非 `npm` 仓库，请改为使用 `curl PUT` 到 `.../repository/<raw-repo>/<path>`。