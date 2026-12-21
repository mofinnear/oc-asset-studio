# SignPath Foundation 免费开源代码签名配置指南

本仓库已内置 GitHub Actions 自动化构建与签名流水线：[`.github/workflows/release-windows.yml`](../.github/workflows/release-windows.yml)。
按以下步骤完成 **SignPath Foundation** 免费开源申请后，每次推送 `v*` Tag（如 `git tag v0.2.0 && git push origin v0.2.0`）都会自动编译、加盖商业数字签名并发布到 GitHub Releases。

---

## 第一步：公开仓库并确认开源协议

SignPath Foundation 免费计划要求：
1. GitHub 仓库为 **Public** 公开仓库；
2. 仓库根目录包含标准 OSI 开源协议文件 `LICENSE`（例如 MIT 或 Apache-2.0）；
3. `README.md` 包含代码签名政策与致谢说明（**本仓库 `README.md` 已为你补齐**）。

---

## 第二步：提交 SignPath Foundation 申请

1. 打开申请页：<https://signpath.org/apply/>
2. 填写你的 GitHub 仓库地址、开源协议与项目简介，说明使用 GitHub Actions 自动构建发布 Windows 桌面端（`OC Asset Studio.exe`）。
3. 审核通过后，登录 SignPath 控制台获取组织 ID（`Organization ID`）。

---

## 第三步：在 SignPath 控制台配置项目与 Artifact

1. 新建 Project，slug 设为 `oc-asset-studio`（或自定义并同步到下方 GitHub Variable）。
2. 在 **Artifact Configuration** 中配置对压缩包内所有 `.exe` 进行 Authenticode 签名（包含 `OC Asset Studio.exe`、`oc-asset-studio.exe`、`studio-log.exe`）：
   ```xml
   <artifact-configuration xmlns="http://signpath.io/artifact-configuration/v1">
     <zip-file>
       <include path="OC Asset Studio.exe" />
       <include path="oc-asset-studio.exe" />
       <include path="studio-log.exe" />
       <pe-file />
     </zip-file>
   </artifact-configuration>
   ```
3. 在 **Signing Policies** 中创建 `release-signing`，绑定 SignPath Foundation 的开源证书，并将审批策略设为信任你的 GitHub 仓库与 `release-windows.yml` 工作流。
4. 在 **API Tokens** 中生成一个供 GitHub Actions 使用的 API Token。

---

## 第四步：在 GitHub 仓库填写 Secret 与 Variables

打开你的 GitHub 仓库 → **Settings** → **Secrets and variables** → **Actions**：

### Repository secrets
| Name | Value |
| :--- | :--- |
| `SIGNPATH_API_TOKEN` | 第三步生成的 SignPath API Token |

### Repository variables
| Name | Value |
| :--- | :--- |
| `SIGNPATH_ORGANIZATION_ID` | SignPath 控制台的 Organization ID（填完即自动启用签名 Job） |
| `SIGNPATH_PROJECT_SLUG` | `oc-asset-studio`（默认可不填） |
| `SIGNPATH_SIGNING_POLICY_SLUG` | `release-signing`（默认可不填） |

> 提示：在未填写 `SIGNPATH_ORGANIZATION_ID` 之前，流水线仍可正常工作（自动跳过 `sign` Job 并直接打包未签名版本），方便你先测试 CI 构建是否通过。

---

## 第五步：发版验证

```bash
git tag v0.2.0
git push origin v0.2.0
```

等待 Actions 完成后，在 GitHub Releases 下载 `OC-Asset-Studio-v0.2.0-windows-x64.zip`，解压后右键 `OC Asset Studio.exe` → **属性** → **数字签名**，即可看到由 **SignPath Foundation** 签发的商业代码签名证书。
