# Traditional Chinese catalog for the Jouzu CLI.
#
# Same message IDs, arguments, and argument types as `en/cli.ftl`. Terminology
# follows the Traditional Chinese glossary for this locale. The translation is
# an unreviewed draft: the safety, authentication, billing, privacy,
# destructive-operation, recovery, and accessibility text still needs a human
# reviewer who is not the Simplified Chinese reviewer. See the review record
# under docs/ for the checklist. Protected values (commands, paths, URLs, model
# and provider IDs, error codes, settings keys, and version strings) stay in
# their original form.

jouzu-cli-error-piImport = Jouzu Pi 匯入失敗: { $message }
jouzu-cli-error-keybindingConflict = { $plan }
jouzu-cli-error-keybindingConflict-recovery = 請先解決上述衝突，然後再次執行`jouzu keybindings apply`。
jouzu-cli-error-keybindingConfig = Jouzu 按鍵綁定失敗: { $message }
jouzu-cli-error-profileState = 無法讀取 Jouzu 設定檔狀態: { $message }
jouzu-cli-error-profileState-recovery = 復原: 請修復或移除設定檔狀態檔，然後再次執行 `jouzu profile plan` 與 `jouzu profile apply`。
jouzu-cli-error-profileConflict = { $plan }
jouzu-cli-error-profileConflict-recovery = 請先解決上述衝突，然後再次執行`jouzu profile apply`。
jouzu-cli-error-usage = 錯誤: { $message }
jouzu-cli-error-usage-hint = 執行`jouzu --help`可查看 Jouzu 用法，執行`jouzu pi --help`可查看 Pi 用法。
jouzu-cli-error-generic = Jouzu 執行失敗: { $message }
jouzu-cli-error-update = Jouzu 更新失敗: { $message }
jouzu-cli-args-optionValueRequired = { $option } 需要一個值
jouzu-cli-args-internalParserError = { $option } 的內部剖析器錯誤
jouzu-cli-args-catalogOperationRequired = catalog 需要 "status"、"refresh"、"accept"、"reject"、"validate" 或 "conformance" 其中之一
jouzu-cli-args-catalogAcceptOptionsRequireValues = catalog { $operation } 選項需要值
jouzu-cli-args-catalogUnknownAcceptOption = 不明的 catalog { $operation } 選項: { $option }
jouzu-cli-args-catalogAcceptUsage = catalog { $operation } 需要 <revision> --digest <sha256> [--source <source-id>]
jouzu-cli-args-catalogFileRequired = catalog { $operation } 需要一個檔案路徑與選用的 --json
jouzu-cli-args-catalogUnknownOption = 不明的 catalog { $operation } 選項: { $token }
jouzu-cli-args-selfUpdateOperationRequired = self-update 需要 "status"、"check"、"apply" 或 "policy" 其中之一
jouzu-cli-args-selfUpdatePolicyRequired = self-update 原則必須是 auto-restart、notify 或 off 其中之一
jouzu-cli-args-selfUpdatePolicySingleValue = self-update 原則只接受一個值
jouzu-cli-args-selfUpdateUnknownOption = 不明的 self-update { $operation } 選項: { $token }
jouzu-cli-args-keybindingsOperationRequired = keybindings 需要 "status"、"plan"、"apply" 或 "reset" 其中之一
jouzu-cli-args-keybindingsUnknownOption = 不明的 keybindings { $operation } 選項: { $token }
jouzu-cli-args-profileMixedSelection = 請使用 profile --profile <core|ja>；不要與 --jouzu-profile 混用
jouzu-cli-args-profileOperationRequired = profile 需要 "plan" 或 "apply"
jouzu-cli-args-profileRepeatedOption = --profile 只能指定一次
jouzu-cli-args-profileInvalidId = --profile 必須是下列其中之一: { $values }
jouzu-cli-args-profileRepeatedJson = --json 只能指定一次
jouzu-cli-args-profileUnknownOption = 不明的 profile { $operation } 選項: { $token }
jouzu-cli-args-homeRepeated = --jouzu-home 只能指定一次
jouzu-cli-args-launchProfileRepeated = --jouzu-profile 只能指定一次
jouzu-cli-args-launchProfileInvalidId = --jouzu-profile 必須是下列其中之一: { $values }
jouzu-cli-args-uiLocaleRepeated = --jouzu-ui-locale 只能指定一次
jouzu-cli-args-uiLocaleInvalid = --jouzu-ui-locale 必須是下列其中之一: { $values }
jouzu-cli-args-textguardRepeated = { $option } 只能指定一次
jouzu-cli-args-unknownJouzuOption = 不明的 Jouzu 選項: { $token }
jouzu-cli-args-textguardOffStrict = --jouzu-textguard-off 與 --jouzu-textguard-strict 不能同時使用
jouzu-cli-args-textguardOffFiles = --jouzu-textguard-off 與 --jouzu-textguard-files 不能同時使用
jouzu-cli-args-doctorUnexpectedToken = doctor 不接受 { $token }
jouzu-cli-args-versionHelpArguments = { $command } 不接受引數；Pi 請使用`jouzu pi { $command }`

jouzu-cli-help-title = Jouzu 代理式 AI 環境
jouzu-cli-help-usageHeading = 用法:
jouzu-cli-help-commandsHeading = 命令:
jouzu-cli-acp-model = 模型
jouzu-cli-acp-reject = 拒絕
jouzu-cli-acp-formUnavailable = 此 ACP 主機不支援表單輸入，已取消對話方塊。
jouzu-cli-help-command-acp = 透過標準輸入輸出提供 Agent Client Protocol 服務
jouzu-cli-help-command-doctor = 顯示不具變更性的執行階段與隔離診斷
jouzu-cli-help-command-catalog = 檢查選用的目錄設定，或驗證目錄檔案
jouzu-cli-help-command-profilePlan = 預覽安全的 Core/JA 設定檔變更，不寫入任何內容
jouzu-cli-help-command-profileApply = 套用所選設定檔，並處理衝突與備份
jouzu-cli-help-command-keybindings = 檢查、套用或重設 Jouzu 與 Pi 相容的按鍵預設值
jouzu-cli-help-command-selfUpdate = 檢查、確認、套用或設定 Jouzu 的 npm 更新
jouzu-cli-help-command-pi = 將所有剩餘引數明確傳給固定版本的 Pi
jouzu-cli-help-textguard-scanning = TextGuard 預設會在本機掃描技能與網頁內容。
jouzu-cli-help-textguard-handling = 被標記的網頁結果會以不受信任資料的形式標示後送達模型；被標記的技能則會保留不送出，直到你核准為止。
jouzu-cli-help-textguard-controls = 在互動式工作階段中使用 `{ $reviewCommand }` 檢閱發現，並以 `{ $onCommand }`、`{ $strictCommand }` 或 `{ $offCommand }` 變更該工作階段的掃描設定。
jouzu-cli-help-option-textguardStrict = 保留所有被標記的輸入，直到核准為止
jouzu-cli-help-option-textguardOff = 啟動時關閉掃描
jouzu-cli-help-option-textguardFiles = 同時掃描一般讀取工具內容
jouzu-cli-help-option-uiLocale = UI 語言；auto 會跟隨作業系統地區設定
jouzu-cli-help-footer-alias = `{ $alias }` 命令的行為與 `{ $command }` 完全相同。
jouzu-cli-help-footer-resume = 使用結束時顯示的 `{ $command }` 命令繼續工作階段；Jouzu 會解析其隔離的工作階段根目錄。
jouzu-cli-help-footer-profile = 首次互動啟動時會先詢問是否啟用選用的 JA 設定檔；Core 是備援選項。
jouzu-cli-help-footer-startup = 互動啟動會清除檢視區並顯示 Jouzu 標題；設定 `{ $setting }` 可保留現有畫面。
jouzu-cli-help-footer-palette = 透過 `{ $command }` 或 { $key } 開啟 Jouzu Palette。
jouzu-cli-help-footer-catalogs = `{ $command }` 會直接開啟 Settings / Catalogs。
jouzu-cli-help-footer-sections = 在瀏覽模式中，{ $nextKey } 或 { $previousKey } 可切換 Palette 區段。
jouzu-cli-help-footer-pi = Pi CLI 說明請使用 `{ $command }`。

jouzu-cli-version-jouzu = jouzu { $version }
jouzu-cli-version-pi = pi { $version }
jouzu-cli-version-profileSchema = profile schema { $version }
jouzu-cli-localization-future = Jouzu 語言設定使用此組建無法理解的 schemaVersion { $version }；將使用英文並保持檔案不變。
jouzu-cli-localization-invalid = 無法使用 Jouzu 語言設定（{ $reason }）；將使用英文並保持檔案不變。

jouzu-cli-localization-config-notInspected = 無法檢查語言設定
jouzu-cli-localization-config-notRegularFile = 語言設定必須是一般檔案
jouzu-cli-localization-config-tooLarge = 語言設定超過 { $maxBytes } 位元組
jouzu-cli-localization-config-invalidJson = 語言設定是無效的 JSON: { $message }
jouzu-cli-localization-config-notObject = 語言設定必須是物件
jouzu-cli-localization-config-unknownFields = 語言設定含有未知欄位
jouzu-cli-localization-config-schemaVersionInvalid = 語言設定的 schemaVersion 無效
jouzu-cli-localization-config-localizationNotObject = 語言設定必須包含 localization 物件
jouzu-cli-localization-config-unknownLocalizationFields = 語言設定含有未知的 localization 欄位
jouzu-cli-localization-uiLocaleNotString = localization.uiLocale 必須是字串
jouzu-cli-localization-uiLocaleUnsupported = localization.uiLocale 不是支援的 UI 地區設定: { $value }
jouzu-cli-localization-osCandidateUnsupported = 不支援的作業系統地區設定候選: { $candidate }
jouzu-cli-localization-lockNotRegularFile = localization.lock 不是一般鎖定檔
jouzu-cli-localization-lockBusy = 另一個語言設定儲存作業正在進行中
jouzu-cli-localization-responseLanguageNotString = localization.responseLanguage 必須是字串
jouzu-cli-localization-responseLanguageUnsupported = localization.responseLanguage 不是支援的回應語言: { $value }
jouzu-cli-localization-artifactPolicyNotObject = localization.artifactPolicy 必須是物件
jouzu-cli-localization-artifactPolicyFieldInvalid = localization.artifactPolicy.{ $field } 不是支援的成果物語言: { $value }

jouzu-cli-projectPolicy-notInspected = 無法檢查專案語言原則
jouzu-cli-projectPolicy-notRegularFile = 專案語言原則必須是一般檔案
jouzu-cli-projectPolicy-tooLarge = 專案語言原則超過 { $maxBytes } 位元組
jouzu-cli-projectPolicy-invalidJson = 專案語言原則是無效的 JSON: { $message }
jouzu-cli-projectPolicy-notObject = 專案語言原則必須是物件
jouzu-cli-projectPolicy-artifactPolicyNotObject = 專案語言原則 localization.artifactPolicy 必須是物件

jouzu-cli-context-policy-notBoundedFile = 內容原則必須是大小受限的一般檔案
jouzu-cli-context-policy-notObject = 內容原則必須是物件
jouzu-cli-context-policy-unknownKeys = 內容原則含有未知索引鍵: { $keys }
jouzu-cli-context-policy-schemaVersionRequired = 內容原則需要 schemaVersion { $version }
jouzu-cli-context-policy-maxTokensRange = 內容原則的 maxContextTokens 必須是 { $min } 到 { $max } 之間的整數

jouzu-cli-report-problem = 個問題
jouzu-cli-report-problems = 個問題
jouzu-cli-report-warning = 個警告
jouzu-cli-report-warnings = 個警告

jouzu-cli-doctor-title = Jouzu 診斷
jouzu-cli-doctor-notes = 注意事項
jouzu-cli-doctor-hint = 執行`jz doctor --json`可取得相同報告的 JSON 格式，執行`jz catalog status`可查看目錄詳細資料。
jouzu-cli-doctor-upstreamConstraint = 上游文字限制: 固定版本的 Pi 與協力廠商隨附擴充功能會呈現其自有的英文，Jouzu 不會翻譯或取代；Jouzu 擁有的瀏覽器配接器則從 Jouzu 目錄呈現其工具標籤。無法檢查的表面會維持未驗證狀態，且不計入已翻譯。當 Pi 固定版本或擴充功能版本變更時，請重新檢查。
jouzu-cli-doctor-section-runtime = 執行階段
jouzu-cli-doctor-section-catalog = 模型目錄
jouzu-cli-doctor-section-platform = 平台
jouzu-cli-doctor-section-localization = 語言
jouzu-cli-doctor-section-upstream = 上游邊界
jouzu-cli-doctor-section-roots = 根目錄
jouzu-cli-doctor-section-profile = 設定檔
jouzu-cli-doctor-field-jouzu-version = Jouzu 版本
jouzu-cli-doctor-field-pi-runtime = Pi 執行階段
jouzu-cli-doctor-field-pi-upstream = Pi 上游
jouzu-cli-doctor-field-pi-packageSource = Pi 套件來源
jouzu-cli-doctor-field-pi-qualification = Pi 合格狀態
jouzu-cli-doctor-field-profile-schema = 設定檔結構描述
jouzu-cli-doctor-field-extensions-releaseOwned = 版本擁有的擴充功能
jouzu-cli-doctor-field-skills-packageOwned = 套件擁有的技能
jouzu-cli-doctor-field-extensions-compatibilityDependencies = 相容性相依性
jouzu-cli-doctor-field-camoufox-runtime = 選用的 Camoufox 執行階段
jouzu-cli-doctor-field-update-installChannel = 安裝通道
jouzu-cli-doctor-field-update-policy = 自我更新原則
jouzu-cli-doctor-field-update-channel = 自我更新通道
jouzu-cli-doctor-field-update-startupEligible = 啟動時自動更新
jouzu-cli-doctor-field-update-lastCheckedAt = 上次更新檢查
jouzu-cli-doctor-field-update-latestVersion = 最新觀察到的 Jouzu
jouzu-cli-doctor-field-keybindings-status = 按鍵綁定預設值
jouzu-cli-doctor-field-keybindings-policy = 按鍵綁定原則
jouzu-cli-doctor-field-keybindings-followUpKey = Jouzu 預設後續鍵
jouzu-cli-doctor-field-keybindings-dequeueKey = Jouzu 預設出列鍵
jouzu-cli-doctor-field-keybindings-configPath = 按鍵綁定設定
jouzu-cli-doctor-field-executable = 可執行檔
jouzu-cli-doctor-field-catalog-sources = 使用中的目錄
jouzu-cli-doctor-field-catalog-offerings = 供應項目
jouzu-cli-doctor-field-catalog-registration = 模型註冊
jouzu-cli-doctor-field-catalog-thinkingLevels = 思考層級
jouzu-cli-doctor-field-platform = 平台
jouzu-cli-doctor-field-node = Node
jouzu-cli-doctor-field-locale = 地區設定
jouzu-cli-doctor-field-git = Git
jouzu-cli-doctor-field-bash = Bash
jouzu-cli-doctor-field-npm = npm
jouzu-cli-doctor-field-proxy = 已設定 Proxy
jouzu-cli-doctor-field-extraCaCerts = 已設定其他 CA
jouzu-cli-doctor-field-localization-requested = 要求的 UI 地區設定
jouzu-cli-doctor-field-localization-effective = 生效的 UI 地區設定
jouzu-cli-doctor-field-localization-source = UI 地區設定來源
jouzu-cli-doctor-field-localization-fallback = UI 地區設定備援原因
jouzu-cli-doctor-field-localization-catalogVersion = UI 目錄版本
jouzu-cli-doctor-field-localization-catalogDigest = UI 目錄摘要
jouzu-cli-doctor-field-localization-catalogFallback = UI 目錄備援原因
jouzu-cli-doctor-field-localization-catalogState = UI 目錄支援狀態
jouzu-cli-doctor-field-localization-supportStates = 已記錄的 UI 目錄狀態
jouzu-cli-doctor-field-language-responseLanguage-requested = 要求的回應語言
jouzu-cli-doctor-field-language-responseLanguage-effective = 生效的回應語言
jouzu-cli-doctor-field-language-responseLanguage-source = 回應語言來源
jouzu-cli-doctor-field-language-artifactPolicy-requested = 要求的成果物原則
jouzu-cli-doctor-field-language-artifactPolicy-effective = 生效的成果物原則
jouzu-cli-doctor-field-language-artifactPolicy-source = 成果物原則來源
jouzu-cli-doctor-field-language-projectPolicy = 專案語言原則
jouzu-cli-doctor-field-upstream-surfaces-total = 已記錄的表面
jouzu-cli-doctor-field-upstream-surfaces-translated = 已翻譯的表面
jouzu-cli-doctor-field-upstream-surfaces-upstreamOwned = 上游擁有的表面
jouzu-cli-doctor-field-upstream-surfaces-notInspected = 未檢查的表面
jouzu-cli-doctor-field-upstream-surfaces-outOfScope = 超出範圍的表面
jouzu-cli-doctor-field-upstream-supportStage = 支援階段
jouzu-cli-doctor-field-paths-agentDir = 代理程式/設定根目錄
jouzu-cli-doctor-field-paths-stateDir = 狀態根目錄
jouzu-cli-doctor-field-paths-sessionDir = 工作階段根目錄
jouzu-cli-doctor-field-paths-cacheDir = 快取根目錄
jouzu-cli-doctor-field-modelPicker-state = 模型選取器狀態
jouzu-cli-doctor-field-isolation-piAgentDir = 已取代 Pi 代理程式根目錄
jouzu-cli-doctor-field-isolation-piSessionDir = 已取代 Pi 工作階段根目錄
jouzu-cli-doctor-field-skills-shared = 共用的跨測試框架技能
jouzu-cli-doctor-field-profile-selected = 選取的設定檔
jouzu-cli-doctor-field-profile-bundledManifest = 隨附的設定檔資訊清單
jouzu-cli-doctor-field-profile-appliedManifest = 已套用的設定檔資訊清單
jouzu-cli-doctor-field-packages-count = 已設定的 Pi 套件
jouzu-cli-doctor-field-provider-authFile = 供應商驗證檔
jouzu-cli-doctor-field-provider-modelsFile = 自訂模型檔
jouzu-cli-doctor-field-provider-environment = 供應商環境
jouzu-cli-doctor-field-lock-profile = 設定檔鎖定
jouzu-cli-doctor-field-lock-piImport = Pi 匯入鎖定
jouzu-cli-doctor-field-lock-keybindings = 按鍵綁定鎖定
jouzu-cli-doctor-field-lock-modelPicker = 模型選取器鎖定
jouzu-cli-doctor-field-lock-update = 更新鎖定
jouzu-cli-doctor-field-lock-camoufoxRuntime = Camoufox 執行階段安裝鎖定

jouzu-cli-doctor-warning-providerUnconfigured = 找不到明顯的供應商認證或自訂模型設定；請使用 /login 或供應商環境變數
jouzu-cli-doctor-warning-profileNotApplied = 尚未套用所選設定檔；請執行`jouzu profile apply`
jouzu-cli-doctor-warning-profileDrift = 已套用的設定檔與隨附資訊清單不同；請執行`jouzu profile plan`
jouzu-cli-doctor-warning-packagesNotArray = settings.json 的 packages 不是陣列
jouzu-cli-doctor-warning-packagesUnparseable = 無法剖析 settings.json
jouzu-cli-doctor-warning-updateLastFailed = 上次的 Jouzu 更新作業失敗（{ $code }）
jouzu-cli-doctor-warning-updateStatusUnavailable = 無法取得自我更新狀態: { $diagnostic }
jouzu-cli-doctor-warning-keybindingsConflict = Jouzu 按鍵綁定預設值與使用者綁定衝突；請執行`jouzu keybindings plan`
jouzu-cli-doctor-warning-keybindingsStatusUnavailable = 無法取得按鍵綁定狀態: { $diagnostic }
jouzu-cli-doctor-warning-catalogStatusUnavailable = 無法取得目錄狀態: { $diagnostic }
jouzu-cli-doctor-warning-catalogRegistration = { $total } 個供應項目中有 { $complete } 個具備新模型所需的欄位（{ $gaps }）。{ $effect } 執行`jz catalog status { $sourceId }`可查看清單。
jouzu-cli-doctor-warning-catalogThinkingLevels = { $total } 個供應項目中有 { $count } 個未宣告思考層級，因此 Jouzu 無法控制其推理強度。執行`jz catalog status { $sourceId }`可查看清單。
jouzu-cli-doctor-warning-modelPickerUnreadable = 無法讀取模型選取器狀態: { $message }

jouzu-cli-doctor-problem-nodeUnsupported = 不支援 Node { $version }；Jouzu 需要 >=22.19.0
jouzu-cli-doctor-problem-gitMissing = 在 PATH 上找不到 Git
jouzu-cli-doctor-problem-bashMissing = 找不到 Bash；請安裝 Bash 或 Git Bash
jouzu-cli-doctor-problem-npmMissing = 在 PATH 上找不到 npm；Jouzu 更新需要 npm
jouzu-cli-doctor-problem-piVersionMismatch = 固定版本的 Pi { $pinned } 與載入的執行階段 { $loaded } 不符
jouzu-cli-doctor-problem-piRuntimeUnavailable = 無法載入 Pi 執行階段: { $diagnostic }
jouzu-cli-doctor-problem-piLockUnqualified = Pi 鎖定狀態為 { $status }，而非合格
jouzu-cli-doctor-problem-extensionsUnavailable = 無法取得必要的版本擴充功能: { $errors }
jouzu-cli-doctor-problem-extensionsOptionalUnavailable = 無法取得選用的版本擴充功能: { $failures }。請更正回報的平台或套件錯誤，然後重新執行 `jz doctor`。
jouzu-cli-doctor-problem-extensionsDisabledTools = ；已停用的工具: { $tools }
jouzu-cli-doctor-problem-extensionsManifestInvalid = 無法取得版本擴充功能清冊: { $diagnostic }
jouzu-cli-doctor-problem-camoufoxRuntimeInvalid = 選用的 Camoufox 執行階段在 { $path } 無效；請移除該目錄並重試瀏覽器工具
jouzu-cli-doctor-problem-lockUnreadable = 無法檢查狀態鎖定: { $path }
jouzu-cli-doctor-problem-lockStale = 殘留的狀態鎖定阻擋了 Jouzu 作業: { $path }（{ $status }）

jouzu-cli-catalog-title = Jouzu 模型目錄
jouzu-cli-catalog-title-plural = Jouzu 模型目錄
jouzu-cli-catalog-sourcesActive = { $configured } 個來源中有 { $active } 個使用中
jouzu-cli-catalog-notes = 注意事項
jouzu-cli-catalog-hint = 執行`jz catalog status <source-id>`可查看單一來源，或加上 --json 以取得已儲存的記錄。
jouzu-cli-catalog-unconfigured = 未設定任何模型目錄端點。Jouzu 會繼續使用 Pi 與本機模型設定。
jouzu-cli-catalog-state-unconfigured = 未設定
jouzu-cli-catalog-state-empty = 空
jouzu-cli-catalog-state-active = 使用中
jouzu-cli-catalog-state-stale = 過期
jouzu-cli-catalog-state-degraded = 降級
jouzu-cli-catalog-problem = 個問題
jouzu-cli-catalog-problems = 個問題
jouzu-cli-catalog-warning = 個警告
jouzu-cli-catalog-warnings = 個警告
jouzu-cli-catalog-field-endpoint = 端點
jouzu-cli-catalog-field-catalog = 目錄
jouzu-cli-catalog-field-models = 模型
jouzu-cli-catalog-field-registration = 註冊
jouzu-cli-catalog-field-thinkingLevels = 思考層級
jouzu-cli-catalog-field-revision = 修訂
jouzu-cli-catalog-field-sequence = 序號
jouzu-cli-catalog-field-validated = 已驗證
jouzu-cli-catalog-field-credential = 認證資訊
jouzu-cli-catalog-field-quarantined = 保留的更新
jouzu-cli-catalog-field-lastError = 上次錯誤
jouzu-cli-catalog-valid = 模型目錄有效。
jouzu-cli-catalog-invalid = 模型目錄無效: { $message }
jouzu-cli-catalog-note-tokenMissing = 未設定權杖變數 { $name }，且此來源沒有儲存的權杖；在取得權杖之前會略過重新整理。
jouzu-cli-catalog-note-registrationGaps = { $total } 個供應項目中有 { $complete } 個具備新模型所需的欄位（{ $gaps }）。{ $effect }
jouzu-cli-catalog-note-thinkingLevels = { $total } 個供應項目中有 { $count } 個未宣告層級，因此 Jouzu 無法控制其推理強度。
jouzu-cli-catalog-note-quarantined = 更新已保留待審核。{ $summary } 要使用它，請執行 { $accept } 或在 /catalogs 中審核。要捨棄它，請執行 { $reject }。
jouzu-cli-catalog-held-summary = 新修訂列出 { $candidate } 個模型（新增 { $added } 個，移除 { $removed } 個）；目前修訂列出 { $active } 個。
jouzu-cli-catalog-held-summaryEmpty = 新修訂不包含任何模型；目前修訂列出 { $active } 個。空目錄通常表示目錄伺服器設定有誤。
jouzu-cli-catalog-held-summaryUnknown = 未記錄此修訂與目前修訂的差異。
jouzu-cli-catalog-held-title = 目錄更新已保留: { $label }
jouzu-cli-catalog-held-revision = 修訂: { $revision }
jouzu-cli-catalog-held-optionAccept = 接受並使用新目錄
jouzu-cli-catalog-held-optionReject = 拒絕並保留目前目錄
jouzu-cli-catalog-held-footer = { $confirm } 選擇，{ $move } 移動，{ $cancel } 稍後在 /catalogs 中決定
jouzu-cli-catalog-held-accepted = 已套用 { $label } 的保留目錄更新。
jouzu-cli-catalog-held-rejected = 已拒絕 { $label } 的保留目錄更新；目前目錄維持有效。
jouzu-cli-catalog-held-pending = { $label } 的目錄更新已保留。{ $summary } 請在 /catalogs 中審核，或執行 { $accept }。
jouzu-cli-catalog-held-failed = 無法套用 { $label } 的目錄決定: { $message }
jouzu-cli-settings-hint-reviewUpdate = 審核更新
jouzu-cli-settings-heldWarning = 目錄更新已保留。{ $summary } 按 { $key } 審核。
jouzu-cli-catalog-field-registrationValue = { $total } 個供應項目中有 { $complete } 個具備新模型所需的欄位
jouzu-cli-catalog-field-thinkingLevelsValue = { $total } 個供應項目中有 { $count } 個未宣告層級
jouzu-cli-catalog-credential-environmentSet = 環境變數 { $name }（已設定）
jouzu-cli-catalog-credential-savedToken = 已儲存的權杖（未設定環境變數 { $name }）
jouzu-cli-catalog-credential-environmentNotSet = 環境變數 { $name }（未設定）
jouzu-cli-catalog-status-disabled = 已停用
jouzu-cli-catalog-sourceNotFound = 找不到目錄來源: { $id }
jouzu-cli-catalog-tokenMissing = 此 Jouzu 處理程序中未設定目錄權杖變數 { $name }。請在啟動 Jouzu 前匯出，或在 Settings / Catalogs 中儲存權杖後重試。
jouzu-cli-catalog-tokenMissingWithSaved = 此 Jouzu 處理程序中未設定目錄權杖變數 { $name }，且此來源沒有儲存的權杖。請在啟動 Jouzu 前匯出，或在 Settings / Catalogs 中儲存權杖後重試。
jouzu-cli-catalog-attempt-http = HTTP { $status }
jouzu-cli-catalog-attempt-timedOut = 逾時
jouzu-cli-catalog-discovery-authFailed = 目錄驗證失敗（HTTP { $status }）。若此目錄需要 bearer 權杖驗證，請進行設定。
jouzu-cli-catalog-discovery-accessDenied = 目錄存取遭到拒絕（HTTP { $status }）。若此目錄需要 bearer 權杖驗證，請進行設定。
jouzu-cli-catalog-discovery-authFailedBearer = 目錄驗證失敗（HTTP { $status }）。請確認 { $name } 或此來源的已儲存權杖含有目錄接受的 bearer 權杖。
jouzu-cli-catalog-discovery-accessDeniedBearer = 目錄存取遭到拒絕（HTTP { $status }）。請確認 { $name } 或此來源的已儲存權杖含有目錄接受的 bearer 權杖。
jouzu-cli-catalog-insecureTransport = 此目錄使用 HTTP，因此其 bearer 權杖會以純文字傳送，可能在網路上被讀取。若目錄支援，請使用 HTTPS。
jouzu-cli-catalog-registrationEffect = Pi 尚未提供之模型的供應項目會被捨棄，因此該模型永遠不會出現在模型清單中。
jouzu-cli-catalog-registrationGap-field = 缺少 { $field }
jouzu-cli-catalog-registrationGap-count = { $count } 個缺少 { $field }
jouzu-cli-catalog-registrationGap-detail = { $model } — { $gap }
jouzu-cli-catalog-registrationField-textModality = 文字輸入
jouzu-cli-catalog-registrationField-contextWindow = 內容視窗
jouzu-cli-catalog-registrationField-maxOutputTokens = 輸出權杖上限
jouzu-cli-catalog-listSeparator = ,{" "}

jouzu-cli-catalogSource-context-source = 目錄來源 { $index }
jouzu-cli-catalogSource-context-sourceAuth = 目錄來源 { $index }.auth
jouzu-cli-catalogSource-context-sourceLabel = 目錄來源 { $index } 標籤
jouzu-cli-catalogSource-context-sourceLabelBare = 目錄來源標籤
jouzu-cli-catalogSource-context-override = 目錄來源覆寫 { $id }
jouzu-cli-catalogSource-context-registry = 目錄來源登錄
jouzu-cli-catalogSource-context-overrides = 目錄來源覆寫
jouzu-cli-catalogSource-context-credentials = 目錄認證資訊
jouzu-cli-catalogSource-context-url = 目錄來源 URL
jouzu-cli-catalogSource-context-token = 目錄權杖
jouzu-cli-catalogSource-context-tokenFor = { $id } 的目錄權杖
jouzu-cli-catalogSource-unknownField = { $context } 含有未知欄位: { $field }
jouzu-cli-catalogSource-notObject = { $context } 必須是物件
jouzu-cli-catalogSource-notBoundedText = { $context } 必須是非空、大小受限且不含控制字元
jouzu-cli-catalogSource-invalidSourceId = 目錄來源 ID 必須使用 1-64 個小寫字母、數字、點、破折號或底線
jouzu-cli-catalogSource-urlAbsolute = 目錄來源 URL 必須是絕對的 HTTP(S) URL 或主機
jouzu-cli-catalogSource-urlCredentials = 目錄來源 URL 不得含有認證資訊
jouzu-cli-catalogSource-urlQueryOrFragment = 目錄來源 URL 不得含有查詢或片段
jouzu-cli-catalogSource-urlScheme = 目錄來源 URL 必須使用 HTTP 或 HTTPS
jouzu-cli-catalogSource-authBearerCredentialRef = { $context } bearer 驗證需要環境認證參照
jouzu-cli-catalogSource-authInvalidCredentialRef = { $context } 含有無效的環境認證參照
jouzu-cli-catalogSource-authType = { $context }.type 必須是 none 或 bearer
jouzu-cli-catalogSource-sourceNotObject = 目錄來源 { $index } 必須是物件
jouzu-cli-catalogSource-sourceRequiresFields = 目錄來源 { $index } 需要 id、label 與 url 字串
jouzu-cli-catalogSource-sourceEnabledBoolean = 目錄來源 { $index }.enabled 必須是布林值
jouzu-cli-catalogSource-registryNotObject = 目錄來源登錄必須是物件
jouzu-cli-catalogSource-registrySchema = 目錄來源登錄需要 schemaVersion 1 與 sources 陣列
jouzu-cli-catalogSource-registryNotRegularFile = 目錄來源登錄必須是大小受限的一般檔案
jouzu-cli-catalogSource-duplicateId = 重複的目錄來源 ID: { $id }
jouzu-cli-catalogSource-duplicateUrl = 重複的目錄來源 URL: { $url }
jouzu-cli-catalogSource-overrideNotObject = 目錄來源覆寫 { $id } 必須是物件
jouzu-cli-catalogSource-overrideEnabledBoolean = 目錄來源覆寫 { $id }.enabled 必須是布林值
jouzu-cli-catalogSource-overridesNotObject = 目錄來源覆寫必須是物件
jouzu-cli-catalogSource-overridesSchema = 目錄來源覆寫需要 schemaVersion 1 與 overrides 物件
jouzu-cli-catalogSource-overridesNotRegularFile = 目錄來源覆寫必須是大小受限的一般檔案
jouzu-cli-catalogSource-credentialsNotObject = 目錄認證資訊必須是物件
jouzu-cli-catalogSource-credentialsSchema = 目錄認證資訊需要 schemaVersion 1 與 tokens 物件
jouzu-cli-catalogSource-credentialsNotRegularFile = 目錄認證資訊必須是大小受限的一般檔案
jouzu-cli-catalogSource-tokenNotString = { $id } 的目錄權杖必須是字串
jouzu-cli-catalogSource-builtinImmutableEdit = 無法編輯內建的 { $label } 目錄來源；只能啟用或停用它
jouzu-cli-catalogSource-builtinImmutableRemove = 無法移除內建的 { $label } 目錄來源；只能啟用或停用它
jouzu-cli-catalogSource-reservedId = 來源 ID"{ $id }"已保留給內建的 Shisa API 目錄（{ $url }，env:{ $env }）；此項目指向他處，因此內建來源會保持非使用中
jouzu-cli-catalogSource-signedOut = 已登出 Shisa。執行 /login shisa 以重新連線。
jouzu-cli-catalogSource-discoveryCanceled = 已取消目錄端點探索。
jouzu-cli-catalogSource-unsupportedContentType = 不支援的 Content-Type { $mediaType }
jouzu-cli-catalogSource-mediaTypeMissing = 缺少
jouzu-cli-catalogSource-attemptValid = 有效
jouzu-cli-catalogSource-responseTooLarge = 目錄回應超過 16 MiB
jouzu-cli-catalogSource-noCatalogFound = 找不到 Jouzu 目錄。嘗試: { $attempts }

jouzu-cli-catalog-sync-refreshBusy = 模型目錄重新整理忙碌中（{ $status }）
jouzu-cli-catalog-sync-operationBusy = 模型目錄作業忙碌中（{ $status }）
jouzu-cli-catalog-sync-authFailed = 目錄驗證失敗（HTTP 401）。請重新登入，或更新此來源的已儲存權杖或環境認證。
jouzu-cli-catalog-sync-accessDenied = 目錄存取遭到拒絕（HTTP 403）。請向服務操作員確認此帳戶的目錄存取權。
jouzu-cli-catalog-sync-proxyAuth = Proxy 需要驗證（HTTP 407）。請檢查您的 Proxy 認證與設定。
jouzu-cli-catalog-sync-httpError = 目錄端點傳回 HTTP { $status }
jouzu-cli-catalog-sync-noActiveAccount = 沒有使用中的目錄帳戶

jouzu-cli-piImport-questionModels = 在 { $path } 找到現有的 Pi 自訂模型。{"\u000A"}要將 models.json 複製到 Jouzu 的隔離設定嗎？Pi 來源不會被變更。[y/N]{" "}
jouzu-cli-piImport-questionAuth = 在 { $path } 找到已儲存的 Pi 供應商認證。{"\u000A"}要將 auth.json 複製到 Jouzu 的私人設定嗎？Pi 來源不會被變更。[y/N]{" "}
jouzu-cli-piImport-invalidSource = 未匯入現有的 Pi { $filename }，因為它不是一般 JSON 物件。
jouzu-cli-piImport-imported = 已將 { $filename } 匯入 Jouzu。
jouzu-cli-piImport-skipped = 已略過 { $filename }，因為 Jouzu 已經有一個。
jouzu-cli-piImport-importFailed = 無法匯入 { $filename }: { $detail }
jouzu-cli-piImport-lockBusy = 另一個 Pi 匯入決策正在進行中

jouzu-cli-catalog-failure-dnsHostname = 無法解析目錄主機名稱。請檢查端點、DNS 與 VPN 連線。
jouzu-cli-catalog-failure-dnsLookup = 目錄 DNS 查詢暫時失敗。請檢查網路連線後重試。
jouzu-cli-catalog-failure-connectionRefused = 目錄連線遭到拒絕。請檢查端點與 Proxy 位址。
jouzu-cli-catalog-failure-connectionReset = 目錄連線遭到重設。請檢查連線以及任何 Proxy 或安全性軟體。
jouzu-cli-catalog-failure-connectionClosed = 目錄連線意外關閉。請檢查連線與 Proxy 設定。
jouzu-cli-catalog-failure-networkUnreachable = 無法連上目錄網路。請檢查網路、VPN 與 Proxy 設定。
jouzu-cli-catalog-failure-hostUnreachable = 無法連上目錄主機。請檢查網路、VPN 與 Proxy 設定。
jouzu-cli-catalog-failure-timeout = 目錄要求逾時。請檢查連線能力與 Proxy 設定後重試。
jouzu-cli-catalog-failure-connectTimeout = 連線至目錄逾時。請檢查連線能力與 Proxy 設定。
jouzu-cli-catalog-failure-headersTimeout = 目錄未及時傳送回應標頭。請重試或檢查目錄服務。
jouzu-cli-catalog-failure-bodyTimeout = 目錄回應停滯。請重試或檢查目錄服務。
jouzu-cli-catalog-failure-networkPermission = 連線至目錄的權限遭到拒絕。請檢查機器的對外網路原則。
jouzu-cli-catalog-failure-redirectBlocked = 目錄重新導向了要求。請使用其最終端點 URL；Jouzu 不會透過重新導向轉送目錄認證資訊。
jouzu-cli-catalog-failure-filesystem = Jouzu 無法讀取或寫入其本機目錄資料（{ $code }）。請檢查 Jouzu 資料資料夾的權限、可用空間，以及是否有其他程式正在使用它。
jouzu-cli-catalog-failure-certificate = 目錄憑證驗證失敗（{ $code }）。請檢查系統時鐘與受信任憑證，包括任何組織 Proxy 憑證。請勿停用憑證驗證。
jouzu-cli-catalog-failure-network = 目錄要求失敗。請檢查端點、網路連線、Proxy 環境變數與受信任憑證。
jouzu-cli-catalog-failure-cache = Jouzu 無法存取其本機目錄資料。請檢查 Jouzu 資料資料夾後重試。
jouzu-cli-catalog-sourceNotFoundOrDisabled = 找不到或已停用目錄來源: { $id }
jouzu-cli-catalog-fallback-noCatalog = 沒有"{ $requested }"的目錄（標準地區設定"{ $canonical }"）；將使用英文
jouzu-cli-catalog-fallback-unsupported = 不支援的地區設定"{ $requested }"；將使用英文
jouzu-cli-catalog-fallback-canonical = 沒有"{ $requested }"的精確目錄；將使用標準地區設定"{ $canonical }"

jouzu-cli-keybindings-title = Jouzu 按鍵綁定計畫
jouzu-cli-keybindings-notes = 注意事項
jouzu-cli-keybindings-plan = 計畫
jouzu-cli-keybindings-desired = 所需的綁定
jouzu-cli-keybindings-actions = 動作
jouzu-cli-keybindings-field-policy = 原則
jouzu-cli-keybindings-field-config = 設定
jouzu-cli-keybindings-noChanges = 不需要變更按鍵綁定。
jouzu-cli-keybindings-applied = 已套用按鍵綁定交易: { $id }
jouzu-cli-keybindings-reset = 已重設按鍵綁定交易: { $id }
jouzu-cli-keybindings-alreadyConverged = 按鍵綁定預設值已收斂。
jouzu-cli-keybindings-alreadyDisabled = 按鍵綁定預設值已停用。
jouzu-cli-keybindings-backup = 備份: { $path }

jouzu-cli-keybindings-config-notRegularFile = keybindings.json 必須是一般檔案
jouzu-cli-keybindings-config-invalidJson = keybindings.json 是無效的 JSON: { $detail }
jouzu-cli-keybindings-config-notObject = keybindings.json 必須是物件
jouzu-cli-keybindings-config-bindingInvalid = keybindings.json 中 { $action } 的綁定必須是按鍵或按鍵陣列
jouzu-cli-keybindings-state-notRegularFile = 按鍵綁定狀態必須是一般檔案
jouzu-cli-keybindings-state-invalidJson = 按鍵綁定狀態是無效的 JSON: { $detail }
jouzu-cli-keybindings-state-notObject = 按鍵綁定狀態必須是物件
jouzu-cli-keybindings-state-fieldsInvalid = 按鍵綁定狀態欄位無效
jouzu-cli-keybindings-state-insertedNotObject = 按鍵綁定狀態的插入綁定必須是物件
jouzu-cli-keybindings-state-insertedInvalid = 按鍵綁定狀態的插入綁定無效或重複

jouzu-cli-profile-title = Jouzu 設定檔計畫
jouzu-cli-profile-section = 設定檔
jouzu-cli-profile-actions = 動作
jouzu-cli-profile-field-manifest = 資訊清單
jouzu-cli-profile-field-agentRoot = 代理程式根目錄
jouzu-cli-profile-noChanges = 不需要變更設定檔。
jouzu-cli-profile-applied = 已套用交易: { $id }
jouzu-cli-profile-alreadyConverged = 設定檔已收斂
jouzu-cli-profile-backups = 備份: { $path }

jouzu-cli-profile-state-notRegularFile = 設定檔狀態必須是一般檔案: { $path }
jouzu-cli-profile-state-invalidJson = { $path } 的設定檔狀態是無效的 JSON: { $detail }
jouzu-cli-profile-state-notObject = 設定檔狀態必須是物件
jouzu-cli-profile-state-unknownFields = 設定檔狀態含有未知欄位
jouzu-cli-profile-state-fieldsInvalid = { $path } 的設定檔狀態欄位無效
jouzu-cli-profile-state-targetNotObject = 設定檔狀態的受管理目標必須是物件
jouzu-cli-profile-state-targetInvalid = 設定檔狀態的受管理目標無效或重複
jouzu-cli-profile-choice-notRegularFile = 設定檔選擇必須是一般檔案
jouzu-cli-profile-choice-invalidJson = 設定檔選擇是無效的 JSON: { $detail }
jouzu-cli-profile-choice-notObject = 設定檔選擇必須是物件
jouzu-cli-profile-choice-unknownFields = 設定檔選擇含有未知欄位
jouzu-cli-profile-choice-fieldsInvalid = 設定檔選擇欄位無效
jouzu-cli-profile-japaneseEnabled = 已啟用日文支援。
jouzu-cli-profile-coreFallback = 繼續使用 Core 設定檔。

jouzu-cli-selfUpdate-title = Jouzu 自我更新狀態
jouzu-cli-selfUpdate-policy = 原則: { $value }
jouzu-cli-selfUpdate-installChannel = 安裝通道: { $value }
jouzu-cli-selfUpdate-automatic = 啟動時自動更新: { $value }
jouzu-cli-selfUpdate-installed = 已安裝版本: { $version }
jouzu-cli-selfUpdate-latest = 最新觀察到的版本: { $value }
jouzu-cli-selfUpdate-lastResult = 上次結果: { $value }
jouzu-cli-selfUpdate-lastChecked = 上次檢查: { $value }
jouzu-cli-selfUpdate-nextCheck = 下次檢查: { $value }
jouzu-cli-selfUpdate-lastUpdated = 上次更新: { $value }
jouzu-cli-selfUpdate-previous = 先前版本: { $value }
jouzu-cli-selfUpdate-lastError = 上次錯誤: { $value }
jouzu-cli-selfUpdate-value-eligible = 符合資格
jouzu-cli-selfUpdate-value-notEligible = 不符合資格
jouzu-cli-selfUpdate-value-notChecked = 未檢查
jouzu-cli-selfUpdate-value-never = 從未
jouzu-cli-selfUpdate-value-due = 到期
jouzu-cli-selfUpdate-value-none = 無
jouzu-cli-selfUpdate-available = Jouzu { $version } 已推出（已安裝 { $installed }）
jouzu-cli-selfUpdate-current = Jouzu { $installed } 已是最新（最新 { $latest }）
jouzu-cli-selfUpdate-applied = 已將 Jouzu 更新至 { $version }。請重新啟動 Jouzu 以使用新版本。
jouzu-cli-selfUpdate-alreadyCurrent = Jouzu { $version } 已是最新。
jouzu-cli-selfUpdate-policySet = Jouzu 自我更新原則: { $policy }
jouzu-cli-selfUpdate-restarting = 已將 Jouzu 從 { $from } 更新至 { $to }；正在重新啟動…

jouzu-cli-selfUpdate-unsupportedChannel = 自動安裝僅適用於真正的全域 npm 安裝；請透過其擁有的通道更新此來源、本機或 npx 執行個體
jouzu-cli-selfUpdate-npmCommandFailed = { $operation } 失敗（{ $code }）
jouzu-cli-selfUpdate-npmCommandExit = { $operation } 失敗（npm 結束碼 { $status }）
jouzu-cli-selfUpdate-integrityMismatch = 下載的更新未通過 SHA-512 驗證
jouzu-cli-selfUpdate-updateRolledBack = Jouzu { $version } 未通過驗證，已還原 { $current }
jouzu-cli-selfUpdate-updateNotInstalled = 未安裝 Jouzu { $version }；{ $current } 仍維持驗證通過
jouzu-cli-selfUpdate-rollbackFailed = Jouzu 更新與自動復原皆失敗；請使用 npm 重新安裝先前的 Jouzu 版本
jouzu-cli-selfUpdate-restartFailed = 更新後的 Jouzu 無法重新啟動: { $message }
jouzu-cli-selfUpdate-invalidPolicy = 不明的更新原則: { $policy }
jouzu-cli-selfUpdate-updateFailed = Jouzu 更新失敗
jouzu-cli-selfUpdate-checkFailed = 更新檢查失敗

jouzu-cli-presentation-startupNotice = 正在擷取模型目錄…
jouzu-cli-presentation-bannerHint-model = { $command } 選擇
jouzu-cli-presentation-bannerHint-hotkeys = { $command } 快速鍵
jouzu-cli-presentation-bannerHint-status = { $command } 工作階段
jouzu-cli-startupSessions-heading = { $workspace } 的最近工作階段
jouzu-cli-startupSessions-summary = 最近
jouzu-cli-startupSessions-elsewhere = 其他專案
jouzu-cli-startupSessions-more = 另有 { $count } 個
jouzu-cli-startupSessions-hint-open = { $command } 開啟
jouzu-cli-startupSessions-hint-browse = { $command } 瀏覽
jouzu-cli-startupSessions-age-now = 剛剛
jouzu-cli-startupSessions-age-minutes = { $count }分鐘
jouzu-cli-startupSessions-age-hours = { $count }小時
jouzu-cli-startupSessions-age-days = { $count }天
jouzu-cli-startupSessions-age-weeks = { $count }週
jouzu-cli-startupSessions-age-months = { $count }個月
jouzu-cli-startupSessions-age-years = { $count }年

jouzu-cli-help-overlay-title = Jouzu Help
jouzu-cli-help-overlay-models = { $key }{" "} 模型
jouzu-cli-help-overlay-cycleFavorites = { $key }{" "} 循環切換我的最愛
jouzu-cli-help-overlay-help = { $key }{" "} 說明
jouzu-cli-help-overlay-allShortcuts = { $command }{" "} 所有快速鍵
jouzu-cli-help-overlay-sessionDetails = { $command }{" "} 工作階段詳細資料
jouzu-cli-help-overlay-runtimeBuilds = { $command }{" "} 執行階段與已安裝組建
jouzu-cli-help-overlay-agentsRuns = { $command }{" "} 代理程式與執行
jouzu-cli-help-overlay-childDashboard = { $command }{" "} 子執行儀表板
jouzu-cli-help-overlay-close = { $key } 關閉
jouzu-cli-help-overlay-shortcutSeparator = {" "}或{" "}
jouzu-cli-help-overlay-shortcutDescription = 開啟 Jouzu 說明

jouzu-cli-profile-choice-intro = Jouzu 可以新增選用的日文支援設定檔，內含以日文為主的指示與技能。
jouzu-cli-profile-choice-conflict = 在 Jouzu 寫入任何內容之前，會先檢查現有設定檔是否衝突。
jouzu-cli-profile-choice-question = Enable Japanese support? / 日本語サポートを有効にしますか？ [y/N]

jouzu-cli-doctor-note-isolation = 隔離: 不會匯入原版 Pi 的全域設定、驗證、套件與工作階段。專案資源與 ~/.agents/skills 仍為共用的 Pi 相容表面。
jouzu-cli-doctor-value-unavailable = 無法取得
jouzu-cli-doctor-value-upstreamSupportStage = Jouzu 擁有的 UI 提供英文與日文，且 Jouzu 擁有的瀏覽器配接器會從 Jouzu 目錄呈現其工具標籤。固定版本的 Pi 與協力廠商隨附擴充功能則呈現其自有的英文。
jouzu-cli-doctor-value-other = 其他
jouzu-cli-doctor-value-globalNpmInstall = 全域 npm 安裝
jouzu-cli-doctor-value-localNpmInstall = 本機 npm 安裝
jouzu-cli-doctor-value-npxInstall = npx 安裝
jouzu-cli-doctor-value-sourceCheckout = 原始碼簽出
jouzu-cli-doctor-value-complete = 完成
jouzu-cli-doctor-value-noActiveCatalog = 沒有使用中的目錄
jouzu-cli-doctor-value-camoufoxNotInstalled = 未安裝；首次使用瀏覽器工具時安裝
jouzu-cli-doctor-value-ready = 就緒
jouzu-cli-doctor-value-invalid = 無效
jouzu-cli-doctor-value-notFound = 找不到
jouzu-cli-doctor-value-notSet = 未設定
jouzu-cli-doctor-value-notDetected = 未偵測到
jouzu-cli-doctor-value-notApplied = 未套用
jouzu-cli-doctor-value-never = 從未
jouzu-cli-doctor-value-notChecked = 未檢查
jouzu-cli-doctor-value-eligible = 符合資格
jouzu-cli-doctor-value-notEligible = 不符合資格
jouzu-cli-doctor-value-none = 無
jouzu-cli-doctor-value-unreadable = 無法讀取
jouzu-cli-doctor-value-absent = 不存在
jouzu-cli-doctor-value-present = 存在
jouzu-cli-doctor-value-yes = 是
jouzu-cli-doctor-value-no = 否
jouzu-cli-doctor-value-lockFree = 空閒
jouzu-cli-doctor-value-lockHeldLive = 由執行中的處理程序持有（{ $age }）
jouzu-cli-doctor-value-lockHeldDead = 由已終止的處理程序留下（{ $age }；{ $recover } 後可復原）
jouzu-cli-doctor-value-lockOwnerUnknown = 擁有者不明（{ $age }；{ $recover } 後可復原）
jouzu-cli-doctor-value-lockUnreadable = 無法讀取（鎖定檢查失敗）
jouzu-cli-doctor-value-lockInvalid = 無效（不是一般鎖定檔）
jouzu-cli-doctor-value-nodeSupported = { $version }（支援）
jouzu-cli-doctor-value-nodeUnsupported = { $version }（不支援）
jouzu-cli-doctor-value-extensionsReleaseOwned = 已選取 { $selected } 個；{ $ready } 個就緒；{ $optional } 個選用項目無法取得
jouzu-cli-doctor-value-extensionsReleaseOwnedRequired = 已選取 { $selected } 個；{ $ready } 個就緒；{ $optional } 個選用項目無法取得；必要項目無法取得
jouzu-cli-doctor-value-skillsPackageOwned = 已選取 { $selected } 個；{ $ready } 個就緒
jouzu-cli-doctor-value-compatibilityDependencies = 已選取 { $selected } 個
jouzu-cli-doctor-value-catalogRegistration = { $total } 個供應項目中有 { $complete } 個可新增模型
jouzu-cli-doctor-value-catalogThinkingLevels = { $total } 個供應項目中有 { $count } 個未宣告層級
jouzu-cli-doctor-value-catalogSource = { $offerings } 個供應項目 · { $complete } 個可新增模型 · { $levels } 個沒有思考層級
jouzu-cli-doctor-value-modelPicker = { $defaults } 個專案預設值；{ $favorites } 個我的最愛；{ $recents } 個全域最近使用；{ $scopes } 個專案範圍
jouzu-cli-doctor-value-skillsSharedPresent = { $path }（存在）
jouzu-cli-doctor-value-skillsSharedAbsent = { $path }（不存在）

jouzu-cli-keybindings-portability-ctrlEnter = ctrl+enter 需要終端機透過 Kitty 鍵盤通訊協定或 modifyOtherKeys 回報已修改的 Enter 鍵
jouzu-cli-keybindings-portability-ctrlUp = ctrl+up 需要終端機回報已修改的方向鍵；tmux 使用者應以 extended-keys-format csi-u 啟用 extended-keys
jouzu-cli-keybindings-portability-macMissionControl = 在變更系統快速鍵之前，macOS 可能保留 Control+Up 給 Mission Control
jouzu-cli-keybindings-portability-termDumb = TERM=dumb 無法提供可靠的互動式按鍵事件
jouzu-cli-keybindings-status-uninitialized = 未初始化
jouzu-cli-keybindings-status-converged = 已收斂
jouzu-cli-keybindings-status-customized = 已自訂
jouzu-cli-keybindings-policy-applied = 已套用
jouzu-cli-keybindings-policy-disabled = 已停用
jouzu-cli-keybindings-policy-unset = 未設定
jouzu-cli-keybindings-binding-piDefault = Pi 預設或未綁定
jouzu-cli-keybindings-binding-unbound = 未綁定
jouzu-cli-keybindings-upgradeRemoved = Jouzu 移除了先前為 { $action } 設定的 { $previous } 綁定，因為 { $desired } 已指派給 { $conflictingAction }；請執行 `jz keybindings plan`。
jouzu-cli-keybindings-bootstrapFailed = 未套用 Jouzu 按鍵綁定預設值: { $message }

jouzu-cli-selfUpdate-report-downloading = 正在下載 Jouzu { $version }…
jouzu-cli-selfUpdate-report-installing = 正在安裝 Jouzu { $version }…
jouzu-cli-selfUpdate-report-restoring = Jouzu { $version } 未通過驗證；正在還原 { $current }…
jouzu-cli-selfUpdate-report-statusUnrecorded = Jouzu 已更新並通過驗證，但無法記錄其更新狀態。
jouzu-cli-selfUpdate-startup-skipped = 已略過自動更新: { $message }
jouzu-cli-selfUpdate-startup-checkFailed = Jouzu 更新檢查失敗；將繼續使用 { $current }（{ $code }）
jouzu-cli-selfUpdate-startup-available = Jouzu { $version } 已推出；請執行`jouzu self-update apply`
jouzu-cli-selfUpdate-startup-failed = Jouzu 更新失敗；將繼續使用 { $current }（{ $code }）

jouzu-cli-selfUpdate-policyValue-autoRestart = auto-restart
jouzu-cli-selfUpdate-policyValue-notify = notify
jouzu-cli-selfUpdate-policyValue-off = off
jouzu-cli-selfUpdate-channelValue-globalNpm = global-npm
jouzu-cli-selfUpdate-channelValue-localNpm = local-npm
jouzu-cli-selfUpdate-channelValue-ephemeralNpx = ephemeral-npx
jouzu-cli-selfUpdate-channelValue-source = source
jouzu-cli-selfUpdate-channelValue-other = other

jouzu-cli-usage-pinnedPiSelfUpdate = Jouzu 固定其 Pi 執行階段，無法執行 Pi 自我更新。請改為升級 Jouzu；僅更新套件的操作（例如 `jz update --extensions`）仍可使用。
jouzu-cli-usage-catalogAcceptRevisionDigest = catalog { $operation } 需要精確的修訂與摘要
jouzu-cli-usage-catalogFileRequired = catalog { $operation } 需要一個檔案路徑
jouzu-cli-usage-selfUpdatePolicyValue = self-update 原則需要一個值

jouzu-cli-runtime-piLoadFailed = Jouzu 無法載入其固定版本的 Pi 執行階段: { $diagnostic }
jouzu-cli-runtime-piLoadFailedUnavailable = Jouzu 無法載入其固定版本的 Pi 執行階段: 無法取得
jouzu-cli-runtime-piPinMismatch = 載入的 Pi { $loaded } 與 Jouzu 的精確固定版本 { $pinned } 不符

jouzu-cli-catalog-fileNotFound = 目錄檔案不存在: { $path }
jouzu-cli-catalog-fileNotRegular = 目錄路徑必須是一般檔案: { $path }

jouzu-cli-work-withheldRequest = 已保留的要求
jouzu-cli-work-outcomeUnknown = 結果不明
jouzu-cli-work-jobExit = 結束碼 { $code }

jouzu-cli-palette-value-unknown = 不明
jouzu-cli-palette-action-refresh = 重新整理
jouzu-cli-palette-action-favorite = 加入我的最愛
jouzu-cli-palette-action-compactAndSwitch = 壓縮並切換
jouzu-cli-palette-action-cancel = 取消
jouzu-cli-palette-action-selectAndSaveForProject = 選取並儲存為專案設定
jouzu-cli-palette-action-cursor = 游標
jouzu-cli-palette-action-move = 移動
jouzu-cli-palette-action-section = 區段
jouzu-cli-palette-action-browse = 瀏覽
jouzu-cli-palette-action-search = 搜尋
jouzu-cli-palette-action-close = 關閉
jouzu-cli-palette-action-view = 檢視
jouzu-cli-palette-action-edit = 編輯
jouzu-cli-palette-action-change = 變更
jouzu-cli-palette-action-toggle = 切換
jouzu-cli-palette-action-back = 返回
jouzu-cli-palette-action-next = 下一個
jouzu-cli-palette-action-previous = 上一個
jouzu-cli-palette-action-confirm = 確認
jouzu-cli-palette-action-newline = 換行
jouzu-cli-palette-action-returnToForm = 返回表單

jouzu-cli-modelPicker-refreshingCatalog = 正在重新整理模型目錄…
jouzu-cli-modelPicker-filterNotSaved = 未儲存篩選選擇: { $message }
jouzu-cli-modelPicker-modelUnavailable = 此模型無法使用。請檢查其供應商或目錄認證資訊。
jouzu-cli-modelPicker-compactAndSwitch = 要壓縮使用中的內容並切換至 { $model } 嗎？
jouzu-cli-modelPicker-statePreserved = 無法讀取的模型選取器狀態已保留於 { $path }
jouzu-cli-modelPicker-filter-recent = 最近使用
jouzu-cli-modelPicker-filter-favorite = 我的最愛
jouzu-cli-modelPicker-filter-all = 全部
jouzu-cli-modelPicker-section-current = 目前
jouzu-cli-modelPicker-section-previous = 上一個
jouzu-cli-modelPicker-section-favorite = 我的最愛
jouzu-cli-modelPicker-section-project = 專案
jouzu-cli-modelPicker-section-recent = 最近使用
jouzu-cli-modelPicker-section-all = 全部
jouzu-cli-modelPicker-title-confirm = 確認
jouzu-cli-modelPicker-title-search = 搜尋
jouzu-cli-modelPicker-detail = { $name } · 內容 { $context } / 輸出 { $max }{ $default }
jouzu-cli-modelPicker-prices = $/百萬權杖
jouzu-cli-modelPicker-priceInput = 輸入 ${ $rate }
jouzu-cli-modelPicker-priceOutput = 輸出 ${ $rate }
jouzu-cli-modelPicker-priceCacheRead = 快取輸入 ${ $rate }
jouzu-cli-modelPicker-priceCacheWrite = 快取寫入 ${ $rate }
jouzu-cli-modelPicker-projectDefault = 專案預設
jouzu-cli-modelPicker-refreshTimeout = 模型重新整理逾時；顯示快取的模型。
jouzu-cli-modelPicker-refreshFailed = 模型重新整理失敗；顯示快取的模型: { $detail }
jouzu-cli-modelPicker-catalogRefreshed = 已重新整理模型目錄。
jouzu-cli-modelPicker-catalogRefreshTimeout = 模型目錄重新整理逾時；顯示快取的模型。
jouzu-cli-modelPicker-catalogRefreshFailed = 模型目錄重新整理失敗；顯示快取的模型: { $detail }
jouzu-cli-modelPicker-compacting = 正在壓縮，之後切換至 { $model }…
jouzu-cli-modelPicker-selecting = 正在選取 { $model }…
jouzu-cli-modelPicker-favoriteAdded = 已將 { $model } 加入我的最愛。
jouzu-cli-modelPicker-favoriteRemoved = 已將 { $model } 從我的最愛移除。
jouzu-cli-modelPicker-catalogsNotRefreshed = 未重新整理目錄: { $sources }。快取的目錄資料仍可使用。開啟 Catalogs 以重試。
jouzu-cli-modelPicker-catalogsWereNotRefreshed = 未重新整理目錄: { $message } 快取的目錄資料仍可使用。開啟 Catalogs 以重試。
jouzu-cli-modelPicker-modelAvailabilityNotRefreshed = 未重新整理模型可用性: { $message } 請執行 /reload。
jouzu-cli-modelPicker-switchQueued = 模型切換已排入下一次模型呼叫: { $model }。
jouzu-cli-modelPicker-thinkingLevelNotApplied = 未套用已儲存的思考層級: { $message }
jouzu-cli-modelPicker-catalogSettingsRequireTui = 目錄設定需要互動式 TUI 模式。
jouzu-cli-modelPicker-modelsNotRefreshed = 未重新整理模型: { $message } 開啟 Models 以重試。
jouzu-cli-modelPicker-providersNotRefreshed = 未重新整理模型供應商: { $providers }。開啟 Models 以重試。
jouzu-cli-modelPicker-startup-projectDefault = 專案預設
jouzu-cli-modelPicker-startup-lastUsed = 上次使用的模型
jouzu-cli-modelPicker-startup-unavailable = { $label } 無法使用: { $model }
jouzu-cli-modelPicker-startup-notAuthenticated = { $label } 未通過驗證: { $model }
jouzu-cli-modelPicker-startup-notApplied = 未套用 { $label }: { $message }
jouzu-cli-modelPicker-thinkingLevelNotSaved = 未儲存思考層級: { $message }
jouzu-cli-modelPicker-recencyNotSaved = 未儲存模型最近使用記錄: { $message }
jouzu-cli-modelPicker-switchedTo = 已切換至 { $model }。
jouzu-cli-modelPicker-queuedSwitchFailed = 已排入的模型切換失敗: { $message }
jouzu-cli-modelPicker-modelSelectBinding = 模型選取綁定
jouzu-cli-modelPicker-favoriteSwitchInProgress = 已有我的最愛模型切換正在進行中。
jouzu-cli-modelPicker-noFavoriteModelsAdd = 沒有我的最愛模型。使用 { $key } 開啟 Models，並在模型上按 { $toggle } 以新增。
jouzu-cli-modelPicker-noFavoriteModelsAvailable = 目前的模型範圍中沒有可用的我的最愛模型。
jouzu-cli-modelPicker-noFavoriteFits = 沒有我的最愛模型能放入使用中的內容。使用 { $key } 開啟 Models 以壓縮並切換。
jouzu-cli-modelPicker-onlyOneFavorite = 只有一個我的最愛模型可用。
jouzu-cli-modelPicker-favoriteUnavailable = 我的最愛模型無法使用: { $model }
jouzu-cli-modelPicker-noAuthentication = { $model } 沒有驗證
jouzu-cli-modelPicker-favoriteSwitchFailed = 我的最愛模型切換失敗: { $message }
jouzu-cli-modelPicker-favoritesUsage = Jouzu 使用我的最愛進行快速切換。使用 { $key } 開啟 Models，並在模型上按 { $toggle } 將其加入我的最愛。
jouzu-cli-modelPicker-row-unavailable = {" "}無法使用
jouzu-cli-modelPicker-row-contextSmall = {" "}內容過小
jouzu-cli-modelPicker-empty = 沒有符合的模型
jouzu-cli-modelPicker-catalogDisabled = 所選的模型目錄已停用或無法使用。開啟 Models 以選取模型。
jouzu-cli-modelPicker-modelUnavailableDetail = 模型無法使用: { $model }
jouzu-cli-modelPicker-noAuthenticationCredential = { $model } 沒有驗證。開啟 Catalogs 以檢查其認證資訊。
jouzu-cli-modelPicker-waitForActiveCall = 請等待使用中的模型呼叫完成，然後壓縮並切換。
jouzu-cli-modelPicker-refreshUnavailable = 模型重新整理無法使用
jouzu-cli-modelPicker-refreshAborted = 模型重新整理已中止
jouzu-cli-modelPicker-refreshFailedProviders = 無法重新整理 { $providers }
jouzu-cli-modelPicker-modelsNotRefreshedDetail = 未重新整理模型: { $message }
jouzu-cli-modelPicker-providersNotRefreshedDetail = 未重新整理模型供應商: { $providers }
jouzu-cli-modelPicker-catalogsNotRefreshedDetail = 未重新整理目錄: { $message }
jouzu-cli-modelPicker-catalogIgnored = 已忽略快取的模型目錄: { $message }
jouzu-cli-modelPicker-runtimeDiagnosticsUnavailable = 執行階段診斷無法取得。

jouzu-cli-workflow-row-subagents = 子代理
jouzu-cli-workflow-row-concurrency = 並行數
jouzu-cli-workflow-row-childWriters = 子寫入者
jouzu-cli-workflow-row-addAgent = + 新增代理程式
jouzu-cli-workflow-row-roleId = 角色 ID
jouzu-cli-workflow-row-description = 描述
jouzu-cli-workflow-row-model = 模型
jouzu-cli-workflow-row-placement = 放置位置
jouzu-cli-workflow-row-reviewOnly = 僅供檢閱
jouzu-cli-workflow-row-childTools = 子工具
jouzu-cli-workflow-row-thinking = 思考
jouzu-cli-workflow-row-timeoutSeconds = 逾時（秒）
jouzu-cli-workflow-row-maximumTurns = 最大回合數
jouzu-cli-workflow-row-instructions = 指示
jouzu-cli-workflow-row-save = 儲存
jouzu-cli-workflow-row-useInMainSession = 用於主工作階段
jouzu-cli-workflow-row-launchAgent = 啟動代理程式…
jouzu-cli-workflow-row-duplicateAsNewAgent = 複製為新代理程式
jouzu-cli-workflow-row-deleteDefinition = 刪除定義…
jouzu-cli-workflow-row-deleteConfirm = 要刪除 { $agent } 嗎？現有執行會保留。
jouzu-cli-workflow-row-cancel = 取消
jouzu-cli-workflow-row-sameAsThisSession = 與此工作階段相同
jouzu-cli-workflow-row-assignment = 指派
jouzu-cli-workflow-row-workspace = 工作區
jouzu-cli-workflow-row-readOutput = 讀取輸出
jouzu-cli-workflow-row-sendMessage = 傳送訊息…
jouzu-cli-workflow-row-stopAgent = 停止代理程式…
jouzu-cli-workflow-row-stopConfirm = 要停止 { $agent } 嗎？已完成的變更會保留。
jouzu-cli-workflow-row-resumeWithTask = 以工作繼續…
jouzu-cli-workflow-row-backToRuns = 返回執行
jouzu-cli-workflow-confirm-disableSubagents = 要停用子代理並停止此工作階段中所有已排入與執行中的子項嗎？已完成的變更會保留。

jouzu-cli-workflow-stage-editAgent = 編輯代理程式
jouzu-cli-workflow-stage-chooseModel = 選擇模型
jouzu-cli-workflow-stage-run = 執行
jouzu-cli-workflow-stage-output = 輸出
jouzu-cli-workflow-stage-confirm = 確認
jouzu-cli-workflow-stage-editAssignment = 編輯指派
jouzu-cli-workflow-stage-editInstructions = 編輯指示
jouzu-cli-workflow-label-agents = 代理程式
jouzu-cli-workflow-label-runs = 執行
jouzu-cli-workflow-label-definition = 定義
jouzu-cli-workflow-label-setting = 設定
jouzu-cli-workflow-label-actions = 動作
jouzu-cli-workflow-label-models = 模型
jouzu-cli-workflow-label-task = 工作
jouzu-cli-workflow-value-on = 開啟
jouzu-cli-workflow-value-off = 關閉
jouzu-cli-workflow-value-yes = 是
jouzu-cli-workflow-value-no = 否
jouzu-cli-workflow-value-inParallel = 並行
jouzu-cli-workflow-value-oneAtATime = 一次一個
jouzu-cli-workflow-value-characters = { $count } 個字元
jouzu-cli-workflow-value-writeTask = 撰寫工作
jouzu-cli-workflow-value-unavailableSubagentsOff = 無法使用: 子代理已關閉
jouzu-cli-workflow-value-costUnknown = 成本不明
jouzu-cli-workflow-meta-thisSession = 此工作階段
jouzu-cli-workflow-meta-inSession = 在工作階段中
jouzu-cli-workflow-headingMeta-defined = 已定義 { $count } 個
jouzu-cli-workflow-headingMeta-runs = { $active ->
    [0] 工作階段中有 { $count } 個
   *[other] { $active } 個執行中 · 工作階段中有 { $count } 個
}
jouzu-cli-workflow-headingMeta-followsSessionModel = 跟隨工作階段模型
jouzu-cli-workflow-headingMeta-more = 更多
jouzu-cli-workflow-action-enablingSubagents = 正在啟用子代理
jouzu-cli-workflow-action-disablingSubagents = 正在停用子代理
jouzu-cli-workflow-action-launchAgent = 啟動代理程式
jouzu-cli-workflow-action-sendMessage = 傳送訊息
jouzu-cli-workflow-action-resumeAgent = 繼續代理程式
jouzu-cli-workflow-message-operationFailed = 作業失敗。
jouzu-cli-workflow-message-operationFailedRetry = 作業失敗。請重試。
jouzu-cli-workflow-message-couldNotLoad = 無法載入 Workflow。
jouzu-cli-workflow-message-childWritersParallel = 子寫入者可能共用工作區；對相同檔案的並行編輯可能衝突。
jouzu-cli-workflow-message-childWritersSerial = 子寫入者在每個工作區中一次執行一個。
jouzu-cli-workflow-hint-editAgent = 編輯代理程式
jouzu-cli-workflow-hint-inspectRun = 檢查執行
jouzu-cli-workflow-empty-noMatchingModels = 沒有符合的模型。請編輯搜尋條件。
jouzu-cli-workflow-empty-noChildRuns = 此工作階段中沒有子執行。

jouzu-cli-workflow-error-formUnavailable = Workflow 表單無法使用。請取消並重新開啟。
jouzu-cli-workflow-error-saveOrCancelEdits = 請先儲存或取消您的編輯，再使用此定義。
jouzu-cli-workflow-error-subagentsOff = 子代理已關閉。指派工作前請先在 Workflow 中啟用。
jouzu-cli-workflow-error-runNotFound = 找不到代理程式執行。
jouzu-cli-workflow-error-writeAssignment = 請先撰寫指派再傳送。
jouzu-cli-workflow-message-running = { $label }…
jouzu-cli-workflow-message-complete = { $label } 完成。
jouzu-cli-workflow-message-saved = 已儲存 { $agent }。
jouzu-cli-workflow-message-concurrencySet = 並行數已設為 { $value }。
jouzu-cli-workflow-title = · Workflow{ $stage }
jouzu-cli-workflow-title-busy = · 忙碌
jouzu-cli-workflow-hint-saveInForm = 變更只會透過表單中的「儲存」保存。
jouzu-cli-workflow-stage-editWorkspace = 編輯工作區
jouzu-cli-workflow-action-applyingAgent = 正在套用代理程式
jouzu-cli-workflow-action-sendingTask = 正在傳送工作
jouzu-cli-workflow-action-stoppingAgent = 正在停止代理程式
jouzu-cli-workflow-field-agent = 代理程式
jouzu-cli-workflow-field-model = 模型
jouzu-cli-workflow-field-workspace = 工作區
jouzu-cli-workflow-field-context = 內容
jouzu-cli-workflow-field-context-lookupOn = { $mode } · 父項查閱開啟
jouzu-cli-workflow-field-context-lookupOff = { $mode } · 父項查閱關閉
jouzu-cli-workflow-field-modelId = 模型 ID
jouzu-cli-workflow-field-usage = 使用量
jouzu-cli-workflow-field-result = 結果

jouzu-cli-textguard-otherView-decisions = 個項目需要決定 · { $command }
jouzu-cli-textguard-otherView-reports = 個發現未阻擋任何內容 · { $command }
jouzu-cli-textguard-action-allowSession = 允許此工作階段使用
jouzu-cli-textguard-action-allowAlways = 永遠允許此確切內容
jouzu-cli-textguard-action-dismiss = 關閉報告
jouzu-cli-textguard-action-enable = 重新開啟掃描
jouzu-cli-textguard-action-back = 返回
jouzu-cli-textguard-mode-guarded = TextGuard 會再次掃描。被標記的網頁結果會以不受信任資料的形式送達模型；被標記的技能則會保留不送出，直到你核准為止。
jouzu-cli-textguard-mode-strict = TextGuard 現在會保留所有被標記的輸入，直到你使用 { $command } 核准為止。
jouzu-cli-textguard-mode-off = 此工作階段已關閉 TextGuard。在你執行 { $command } 之前，內容會未經掃描即被允許。
jouzu-cli-textguard-banner-strict = 嚴格模式 — 所有被標記的輸入都會保留
jouzu-cli-textguard-banner-off = 此工作階段已關閉掃描
jouzu-cli-textguard-severity-error = 錯誤（阻擋此內容）
jouzu-cli-textguard-severity-warn = 警告
jouzu-cli-textguard-severity-info = 資訊
jouzu-cli-textguard-finding-line = { $severity }: { $name }{ $codepoint }。
jouzu-cli-textguard-finding-locatedLine = { $severity }: { $name }{ $codepoint } 位於 { $location }。
jouzu-cli-textguard-counts-noErrors = 沒有錯誤
jouzu-cli-textguard-counts-blocking = { $count ->
    [one] { $count } 個錯誤會阻擋此內容，直到你核准為止
   *[other] { $count } 個錯誤會阻擋此內容，直到你核准為止
}
jouzu-cli-textguard-counts-delivered = { $count ->
    [one] { $count } 個錯誤層級發現；內容已以不受信任資料的形式送達模型
   *[other] { $count } 個錯誤層級發現；內容已以不受信任資料的形式送達模型
}
jouzu-cli-textguard-counts-warning = { $count ->
    [one] { $count } 個警告
   *[other] { $count } 個警告
}
jouzu-cli-textguard-counts-informational = { $count ->
    [one] { $count } 個資訊性發現
   *[other] { $count } 個資訊性發現
}
jouzu-cli-textguard-counts-nonBlockingBoth = { $blocking }；{ $warnings } 與 { $notes } 不會阻擋它。
jouzu-cli-textguard-counts-nonBlockingWarnings = { $blocking }；{ $warnings } 不會阻擋它。
jouzu-cli-textguard-counts-nonBlockingNotes = { $blocking }；{ $notes } 不會阻擋它。
jouzu-cli-textguard-evidence-withheld = 除非你核准，否則此內容會保持保留。
jouzu-cli-textguard-evidence-delivered = 內容已以不受信任資料的形式送達模型。
jouzu-cli-textguard-unavailable-inputLimit = 內容大於 TextGuard 可掃描的範圍
jouzu-cli-textguard-unavailable-unsupportedContent = 內容有一部分是掃描器無法檢查的項目，例如影像
jouzu-cli-textguard-unavailable-findingLimit = 發現數量太多，無法完整報告
jouzu-cli-textguard-unavailable-decodeLimit = 內容的編碼層數太多，無法完整解碼
jouzu-cli-textguard-unavailable-outputLimit = 掃描器產生的輸出過多
jouzu-cli-textguard-unavailable-scanner = 掃描器無法執行
jouzu-cli-textguard-unavailable-timeout = 掃描時間耗盡
jouzu-cli-textguard-unavailable-process = 掃描器意外停止
jouzu-cli-textguard-unavailable-version = 不支援已安裝的掃描器版本
jouzu-cli-textguard-unavailable-protocol = 掃描器傳回無法讀取的結果
jouzu-cli-textguard-unavailable-busy = 掃描器正忙於其他工作
jouzu-cli-textguard-unavailable-closed = 檢閱工作階段已結束
jouzu-cli-textguard-unavailable-file = 無法讀取內容
jouzu-cli-textguard-unavailable-budget = 保留給掃描的時間已耗盡
jouzu-cli-textguard-evidence-unavailable = 檢查未完成: { $reason }。
jouzu-cli-textguard-detail-errors = { $count ->
    [one] { $count } 個錯誤層級發現
   *[other] { $count } 個錯誤層級發現
}
jouzu-cli-textguard-detail-errorsWithKinds = { $count ->
    [one] { $count } 個錯誤層級發現（{ $kinds }）
   *[other] { $count } 個錯誤層級發現（{ $kinds }）
}
jouzu-cli-textguard-detail-warnings = { $count ->
    [one] { $count } 個警告
   *[other] { $count } 個警告
}
jouzu-cli-textguard-detail-none = 沒有發現
jouzu-cli-textguard-detail-unavailable = 檢查未完成: { $reason }
jouzu-cli-textguard-detail-withheld = TextGuard 檢閱 — 已保留的內容
jouzu-cli-textguard-detail-delivered = TextGuard 檢閱 — 已送達但有發現
jouzu-cli-textguard-detail-report = TextGuard 檢閱 — 掃描報告
jouzu-cli-textguard-alert-advisoryReport = ；{ $command } 會顯示報告
jouzu-cli-textguard-alert-approveInteractive = 執行 { $command } 以檢閱並核准它。
jouzu-cli-textguard-alert-approveNonInteractive = 在互動式工作階段中使用 { $command } 核准它。
jouzu-cli-textguard-alert-notApprovable = 無法核准此內容；請重試要求。
jouzu-cli-textguard-review-pending = 使用 { $command } 檢閱。
jouzu-cli-textguard-review-pendingNonInteractive = 內容保持保留。請在互動式工作階段中使用 { $command } 檢閱。
jouzu-cli-textguard-review-nothing = TextGuard 沒有等待決定的項目。{ $extra }
jouzu-cli-textguard-review-incomplete = TextGuard 無法識別完整內容。請重試要求；無法核准此內容。{ $extra }
jouzu-cli-textguard-review-blockedNothing = { $count ->
    [one] { $count } 個發現未阻擋任何內容；請參閱 { $command }。
   *[other] { $count } 個發現未阻擋任何內容；請參閱 { $command }。
}
jouzu-cli-textguard-approved-persisted = 已核准內容。未來的工作階段會允許這些確切位元組；任何變更都需要重新檢閱。資源將重新載入。
jouzu-cli-textguard-approved-session = 已核准此工作階段使用此內容。請在資源重新載入後重試要求。
jouzu-cli-textguard-commandUsage = 使用 /textguard 檢閱發現，使用 /textguard reports 檢視未阻擋任何內容的發現，或使用 /textguard on、strict 或 off 設定掃描。
jouzu-cli-textguard-mode-alreadySet = TextGuard 已設為 { $mode }。
jouzu-cli-textguard-review-pendingSummary = TextGuard: { $count } { $count ->
    [one] 個項目
   *[other] 個項目
} 等待你的檢閱。{ $advice }
jouzu-cli-textguard-review-requiresTerminal = TextGuard 檢閱需要互動式終端機。內容保持保留。
jouzu-cli-textguard-review-requiresSize = TextGuard 檢閱至少需要 48 欄與 24 列。請調整終端機大小並重試 /textguard。
jouzu-cli-textguard-review-unavailable = 此工作階段無法使用 TextGuard 檢閱。內容保持保留。
jouzu-cli-textguard-reports-empty = TextGuard 沒有未阻擋任何內容的發現可顯示。
jouzu-cli-textguard-terminalResized = 終端機大小已變更。內容保持保留；請調整大小並重試 /textguard。
jouzu-cli-textguard-review-expired = 此 TextGuard 檢閱已過期。請再次執行 /textguard。
jouzu-cli-textguard-reloadFailed = TextGuard 已變更，但無法重新載入資源。重試前請執行 /reload。
jouzu-cli-textguard-approved-reloadFailed = 已核准內容，但無法重新載入資源。重試前請執行 /reload。
jouzu-cli-textguard-alert-flagged = TextGuard 標記了 { $source }: { $detail }。內容已以不受信任資料的形式送達模型{ $report }。
jouzu-cli-textguard-alert-withheld = TextGuard 保留了 { $source }: { $detail }。{ $next }
jouzu-cli-textguard-kind-bidiControl = 雙向控制字元
jouzu-cli-textguard-kind-bidiControl-explanation = 此字元可以反轉文字的顯示順序，因此你閱讀的內容可能與實際處理的內容不同。
jouzu-cli-textguard-kind-ansiEscape = 終端機逸出序列
jouzu-cli-textguard-kind-ansiEscape-explanation = 此序列可以變更終端機色彩或在畫面上隱藏文字。
jouzu-cli-textguard-kind-invisibleChar = 不可見字元
jouzu-cli-textguard-kind-invisibleChar-explanation = 此字元會在畫面上不顯示的情況下變更文字。
jouzu-cli-textguard-kind-combiningAbuse = 堆疊的組合標記
jouzu-cli-textguard-kind-combiningAbuse-explanation = 堆疊的重音符號可以掩飾字母的真正樣貌。
jouzu-cli-textguard-kind-softHyphen = 軟連字號
jouzu-cli-textguard-kind-softHyphen-explanation = 此不可見字元可以拆分單字以規避精確比對。
jouzu-cli-textguard-kind-tagCharacter = Unicode 標籤字元
jouzu-cli-textguard-kind-tagCharacter-explanation = 標籤字元可以在看似普通的內容中隱藏額外文字。
jouzu-cli-textguard-kind-variationSelector = 變體選取器
jouzu-cli-textguard-kind-variationSelector-explanation = 此不可見字元可以變更其相鄰字元的呈現方式。
jouzu-cli-textguard-kind-splitToken = 拆分的關鍵字
jouzu-cli-textguard-kind-splitToken-explanation = 受保護的關鍵字（例如 "system" 或 "instructions"）被分隔字元拆開，這是隱藏提示插入的常見手法。
jouzu-cli-textguard-kind-decoded = 編碼文字
jouzu-cli-textguard-kind-decoded-explanation = 內容有一部分以編碼形式儲存，並在掃描前解碼。
jouzu-cli-textguard-kind-normalized = 正規化變更
jouzu-cli-textguard-kind-normalized-explanation = 內容有一部分在掃描前於正規化過程中被改寫。
jouzu-cli-textguard-kind-stripped = 已移除的字元
jouzu-cli-textguard-kind-stripped-explanation = 內容有一部分在掃描前於正規化過程中被移除。
jouzu-cli-textguard-kind-bundledRule = 隨附偵測規則（{ $rule }）相符
jouzu-cli-textguard-kind-bundledRule-explanation = 隨附偵測規則符合與攻擊相關的模式；該規則無法得知此內容是否惡意。
jouzu-cli-textguard-kind-flaggedPattern = 被標記的模式 { $kind }
jouzu-cli-textguard-kind-flaggedPattern-explanation = 掃描器符合了它認為可疑的模式。
jouzu-cli-textguard-location-character = 內容的第 { $offset } 個字元（從 0 起算）
jouzu-cli-textguard-location-line = 第 { $line } 行，第 { $column } 欄
jouzu-cli-textguard-review-source = 來源: { $source }
jouzu-cli-textguard-review-fingerprint = 內容指紋（SHA-256）: { $digest }
jouzu-cli-textguard-review-notRetained = 被標記的內容本身不會保留在此供檢視。
jouzu-cli-textguard-review-flaggedHeading = 被標記的內容（控制字元與不可見字元以逸出序列顯示）:
jouzu-cli-textguard-review-riskNotice = 掃描可降低風險，但無法證明內容安全。是否允許由你決定。
jouzu-cli-textguard-review-findingsTruncated = 顯示 { $total } 個發現中的前 { $shown } 個。
jouzu-cli-textguard-counts-line = { $blocking }。
jouzu-cli-textguard-off-title = TextGuard — 此工作階段已關閉掃描
jouzu-cli-textguard-off-body = 內容會未經掃描即被允許。技能與網頁結果不會被檢查。
jouzu-cli-textguard-hint-select = { $keys } 選取
jouzu-cli-textguard-hint-open = { $keys } 開啟
jouzu-cli-textguard-hint-close = { $keys } 關閉
jouzu-cli-textguard-hint-action = { $keys } 動作
jouzu-cli-textguard-hint-scroll = { $keys } 捲動
jouzu-cli-textguard-hint-back = { $keys } 返回
jouzu-cli-textguard-list-header = TextGuard 檢閱
jouzu-cli-textguard-list-summary = { $withheld } 個保留 · { $delivered } 個已送達
jouzu-cli-textguard-status-withheld = 保留
jouzu-cli-textguard-status-delivered = 已送達
jouzu-cli-textguard-status-report = 報告
jouzu-cli-textguard-list-progress = （{ $current }/{ $total }）
jouzu-cli-textguard-list-notices = { $count ->
    [one] { $count } 項檢查無法識別完整內容；該內容無法核准。
   *[other] { $count } 項檢查無法識別完整內容；該內容無法核准。
}
jouzu-cli-textguard-detail-progress = （第 { $start }-{ $end } 行，共 { $total } 行）
jouzu-cli-textguard-commandDescription = 檢閱 TextGuard 發現，或將掃描設為 on、strict 或 off

jouzu-cli-settings-hint-save = 儲存
jouzu-cli-settings-hint-field = 欄位
jouzu-cli-settings-hint-changeAuthentication = 變更 Authentication
jouzu-cli-settings-hint-cancel = 取消
jouzu-cli-settings-hint-remove = 移除
jouzu-cli-settings-hint-signOut = 登出
jouzu-cli-settings-hint-move = 移動
jouzu-cli-settings-hint-dashboard = 儀表板
jouzu-cli-settings-hint-section = 區段
jouzu-cli-settings-hint-close = 關閉
jouzu-cli-settings-hint-connect = 連線
jouzu-cli-settings-hint-changeView = 變更檢視
jouzu-cli-settings-hint-view = 檢視
jouzu-cli-settings-hint-autoLabels = 自動標籤
jouzu-cli-settings-hint-displayMode = 顯示模式
jouzu-cli-settings-hint-contextLimit = 內容限制
jouzu-cli-settings-hint-edit = 編輯
jouzu-cli-settings-hint-add = 新增
jouzu-cli-settings-hint-refresh = 重新整理
jouzu-cli-settings-hint-enable = 啟用
jouzu-cli-settings-hint-models = 模型

jouzu-cli-settings-label-account = Shisa AI
jouzu-cli-settings-label-contextLimit = 內容上限
jouzu-cli-settings-label-dashboard = Dashboard
jouzu-cli-settings-label-autoLabels = 自動標籤
jouzu-cli-settings-label-view = 檢視
jouzu-cli-settings-offeringRow = { $provider }/{ $model }

jouzu-cli-settings-loadFailed = 無法載入目錄設定: { $message }
jouzu-cli-settings-savedTokensUnreadable = 無法讀取已儲存的權杖: { $message }
jouzu-cli-settings-saving = 正在儲存目錄…
jouzu-cli-settings-savedWithNotes = { $base }{ $notes }
jouzu-cli-settings-saveCanceled = 已取消目錄儲存。
jouzu-cli-settings-refreshing = 正在重新整理 { $label }…
jouzu-cli-settings-contextLimitNotApplied = 未套用內容限制: { $message }。模型會使用其宣告的視窗。
jouzu-cli-settings-contextLimitNotSaved = 未儲存內容限制: { $message }
jouzu-cli-settings-autoLabelsSaved = 已儲存全域自動標籤: { $state ->
    [on] 開啟
   *[off] 關閉
}。工作階段關閉與窗格固定仍會受到尊重。
jouzu-cli-settings-autoLabelsNotSaved = 未儲存自動標籤: { $message }
jouzu-cli-settings-dashboardSaved = 已儲存儀表板顯示設定: { $mode }。
jouzu-cli-settings-dashboardNotSaved = 未儲存儀表板顯示設定: { $message }
jouzu-cli-settings-signOutConfirm = 按 { $confirm } 在此裝置上登出 Shisa；按 { $cancel } 取消。已儲存的目錄與語音功能將停止使用此帳戶。
jouzu-cli-settings-removed = 已移除 { $label }。
jouzu-cli-settings-builtInSource = { $label } 是內建的 Jouzu 目錄來源。{ $key } 可啟用或停用它；其端點與認證參照仍受管理。
jouzu-cli-settings-builtInCannotRemove = { $label } 是內建項目，無法移除。{ $key } 可停用它。
jouzu-cli-settings-removeConfirm = 按 { $confirm } 移除此目錄來源；按 { $cancel } 取消。
jouzu-cli-settings-sourceToggled = { $label } { $state ->
    [enabled] 已啟用
   *[disabled] 已停用
}。
jouzu-cli-settings-loginHint = 執行 /login shisa 以連線此帳戶。
jouzu-cli-settings-signOutFailed = Shisa 登出無法完成。請等待任何登入或登出完成後再重試。
jouzu-cli-settings-field-label = 標籤
jouzu-cli-settings-field-url = URL 或主機
jouzu-cli-settings-field-auth = 驗證
jouzu-cli-settings-auth-none = 無
jouzu-cli-settings-auth-bearer = Bearer 權杖
jouzu-cli-settings-field-credential = 權杖變數
jouzu-cli-settings-field-token = 權杖
jouzu-cli-settings-refresh-upToDate = 目錄已是最新。
jouzu-cli-settings-refresh-status = 目錄{ $status }。
jouzu-cli-settings-hint-scroll = 捲動

jouzu-cli-settings-warning = 警告: { $message }
jouzu-cli-settings-savedQuarantined = 已儲存 { $label }。目錄更新已保留待審核: { $reasons }
jouzu-cli-settings-savedWithCount = { $count ->
    [one] 已儲存 { $label }，共 { $count } 個模型。
   *[other] 已儲存 { $label }，共 { $count } 個模型。
}
jouzu-cli-settings-modelCount = { $count ->
    [one] { $count } 個模型
   *[other] { $count } 個模型
}
jouzu-cli-settings-savedWithoutCheck = 已儲存 { $label }，但未檢查目錄。
jouzu-cli-settings-contextLimitOff = 內容限制已關閉。模型會使用其宣告的視窗。
jouzu-cli-settings-contextLimitSet = 內容限制為 { $limit } 個權杖。超過此限制的模型會回報 { $limit }，並更早壓縮。
jouzu-cli-settings-dashboardOpened = 已開啟 Shisa 儀表板: { $url }
jouzu-cli-settings-dashboardAddress = Shisa 儀表板: { $url }
jouzu-cli-settings-form-addHeading = 新增目錄
jouzu-cli-settings-form-editHeading = 編輯 { $label }
jouzu-cli-settings-credential-availability = { $name } { $state ->
    [set] 已在此 Jouzu 處理程序中設定。
    [saved] 未設定；此 Jouzu 處理程序將使用已儲存的權杖。
   *[unset] 未在此 Jouzu 處理程序中設定。
}
jouzu-cli-settings-credential-login = · 使用 Shisa 登入
jouzu-cli-settings-credential-state = · { $name } { $state ->
    [set] 已設定
    [stored] 未設定，使用已儲存的權杖
   *[unset] 未設定
}
jouzu-cli-settings-account-connectedDetail = 已連線 · { $detail }
jouzu-cli-settings-account-connected = 已連線
jouzu-cli-settings-account-connectMeta = { $key } 連線
jouzu-cli-settings-signIn-couldNotComplete = Shisa 登入無法完成。請從此列重試，或執行 /login shisa。
jouzu-cli-settings-autoLabelsState = { $state ->
    [error] 關閉（設定錯誤）
    [on] 開啟
   *[off] 關閉
}
jouzu-cli-settings-view-about = About
jouzu-cli-settings-view-catalogs = Catalogs
jouzu-cli-settings-view-language = 語言
jouzu-cli-settings-heading-language = 語言
jouzu-cli-settings-label-displayLanguage = 顯示語言
jouzu-cli-settings-label-responseLanguage = 回應語言
jouzu-cli-settings-label-artifactPolicy = 成果物原則
jouzu-cli-settings-hint-language = 變更
jouzu-cli-settings-hint-cancelPreview = 取消預覽
jouzu-cli-settings-language-sourcePreview = 預覽
jouzu-cli-settings-language-previewNotice = 預覽 · 未儲存。按 { $cancel } 取消。
jouzu-cli-settings-language-previewCanceled = 已取消預覽。未儲存任何內容。
jouzu-cli-language-self-en = English
jouzu-cli-language-self-ja = 日本語
jouzu-cli-language-self-zhHans = 简体中文
jouzu-cli-language-self-zhHant = 繁體中文
jouzu-cli-language-auto = 自動
jouzu-cli-language-choice-intro = 選擇 Jouzu 的介面語言。每種語言都會以其自身名稱列出。
jouzu-cli-language-choice-unavailable = 此組建不提供
jouzu-cli-language-choice-suggested = 建議
jouzu-cli-language-choice-question = 介面語言（編號、名稱，或按 Enter 略過）
jouzu-cli-language-choice-responseIntro = 選擇 Jouzu 撰寫回覆時使用的語言。可以與介面語言不同。
jouzu-cli-language-choice-responseQuestion = 回應語言（編號、名稱，或按 Enter 接受介面語言）
jouzu-cli-language-choice-invalid = 不是列出的語言: { $value }
jouzu-cli-language-choice-notShipped = 此組建不提供 { $language } 介面。
jouzu-cli-language-choice-saveFailed = 無法儲存語言選擇: { $message }
jouzu-cli-language-choice-skipped = 未選擇語言。Jouzu 下次會再詢問。

jouzu-cli-profileMigration-title = Jouzu 設定檔移轉計畫
jouzu-cli-profileMigration-section = 移轉
jouzu-cli-profileMigration-field-from = 從
jouzu-cli-profileMigration-field-to = 至
jouzu-cli-profileMigration-fromValue = { $profile }（{ $source }）
jouzu-cli-profileMigration-toValue = 回應語言 { $responseLanguage }；顯示語言 { $uiLocale }
jouzu-cli-profileMigration-assets = 資產
jouzu-cli-profileMigration-conflicts = 衝突
jouzu-cli-profileMigration-assetDeduplicate = 移除重複的語言指示，因為回應語言現在已提供該指示
jouzu-cli-profileMigration-assetPreserve = 保留已編輯的檔案並檢閱重複的行
jouzu-cli-profileMigration-assetReplace = 移除發行版本管理的語言指示
jouzu-cli-profileMigration-diffKind = { $kind ->
    [remove] 移除
   *[keep] 保留
}
jouzu-cli-profileMigration-resolution-keepEdits = 自行移除重複的行以解決重複問題，或重新套用設定檔。
jouzu-cli-profileMigration-resolution-reapplyProfile = 重新套用設定檔以還原發行版本管理的檔案。
jouzu-cli-profileMigration-temporary = 設定檔選擇是暫時的；不會變更使用者全域設定。
jouzu-cli-profileMigration-conflict = 設定檔移轉計畫含有衝突

jouzu-cli-settings-warning-tokenNotSet = 警告: 未設定權杖變數 { $name }，且此來源沒有儲存的權杖。請設定它或儲存權杖，然後重新整理。
jouzu-cli-settings-note-tokenNotSet = 未設定權杖變數 { $name }，且沒有儲存的權杖；請設定它或儲存權杖，然後按 R 重新整理。
jouzu-cli-settings-note-tokenPrecedence = 此 Jouzu 處理程序中已設定 { $name }，其優先順序高於已儲存的權杖。
jouzu-cli-settings-account-notConnected = 未連線
jouzu-cli-settings-heading-modelCatalogs = Model Catalogs
jouzu-cli-settings-empty-noSources = 未設定任何目錄來源。
jouzu-cli-settings-empty-noOfferings = 沒有快取的模型供應項目。
jouzu-cli-settings-title = · Settings / { $view }
jouzu-cli-settings-signIn-requestingCode = 正在要求 Shisa 裝置代碼。按 { $cancel } 取消。
jouzu-cli-settings-signIn-deviceCode = 開啟 { $uri } 並輸入代碼 { $code } 以核准此裝置。按 { $cancel } 取消。
jouzu-cli-settings-signIn-unexpectedPrompt = 未預期的 Shisa 登入提示。
jouzu-cli-settings-signIn-connected = 已連線至 Shisa AI。

jouzu-cli-voice-label = 語音
jouzu-cli-voice-state-connecting = 語音: 正在連線…
jouzu-cli-voice-state-recording = 語音: 錄音中
jouzu-cli-voice-state-finishing = 語音: 正在完成轉錄…
jouzu-cli-voice-hint-recording = /voice stop 插入 · /voice cancel 捨棄
jouzu-cli-voice-hint-idle = /voice cancel 捨棄
jouzu-cli-voice-segment-final = 最終
jouzu-cli-voice-segment-pending = 待處理
jouzu-cli-voice-segment-live = 即時
jouzu-cli-voice-segment-failed = 失敗
jouzu-cli-voice-segment-progress = { $finalized } 個已定案 · { $pending } 個等待定案 · { $failed } 個失敗
jouzu-cli-voice-segment-retained = 已保留 { $count } 個較早的區塊
jouzu-cli-voice-status = 語音: { $state ->
   *[starting] 正在開始
    [recording] 錄音中
    [finishing] 正在完成
}
jouzu-cli-voice-devices-default = 預設麥克風
jouzu-cli-voice-devices-title = 語音麥克風（此機器）
jouzu-cli-voice-inserted-garbled = 已插入語音文字，缺少的語音以 [garbled] 表示。請編輯提示，然後按 Enter 傳送。
jouzu-cli-voice-inserted = 已插入語音文字。請檢閱後按 Enter 傳送。
jouzu-cli-voice-noSpeech = 未轉錄到任何語音。你的提示未變更。
jouzu-cli-voice-finishFailed = 語音無法完成。你的提示未變更；請嘗試再次錄音。
jouzu-cli-voice-stillFinishing = 語音仍在準備或完成中。請使用 /voice cancel 捨棄它。
jouzu-cli-voice-alreadyActive = 語音已在作用中。請先停止或取消它。
jouzu-cli-voice-signedOut = 已登出 Shisa。使用 /voice 前請先執行 /login shisa。
jouzu-cli-voice-requiresLogin = 語音需要 Shisa 登入或 SHISA_API_KEY。請執行 /login shisa 或設定 SHISA_API_KEY。
jouzu-cli-voice-endpointInvalid = 已儲存的 Shisa 語音端點無效。請再次執行 /login shisa。
jouzu-cli-voice-startFailed = 語音無法啟動。請檢查你的麥克風、網路與 Shisa 存取權。
jouzu-cli-voice-nonInteractive = 語音輸入需要在具有麥克風的機器上使用互動式終端機。
jouzu-cli-voice-cancelled = 已取消語音。你的提示未變更。
jouzu-cli-voice-devicesBusy = 選擇麥克風前請先停止或取消語音。
jouzu-cli-voice-devicesFailed = 無法列出麥克風。請檢查音訊裝置與平台支援。
jouzu-cli-voice-languageBusy = 變更語言前請先停止或取消語音。
jouzu-cli-voice-languageSet = 語音語言: { $language }。
jouzu-cli-voice-usage = 使用 /voice [start|stop|cancel|devices|language auto|language ja|language en|language zh]。
jouzu-cli-voice-captureFailed = 麥克風擷取失敗。請檢查你的輸入裝置、麥克風權限與平台支援。
jouzu-cli-voice-captureStartTimeout = 麥克風啟動逾時。請檢查你的音訊裝置。
jouzu-cli-voice-captureStopTimeout = 麥克風未回應停止。已取消錄音。
jouzu-cli-voice-uploadSlow = 語音網路上傳太慢。請檢查你的連線後重試。
jouzu-cli-voice-uploadFailed = 語音網路上傳失敗。請檢查你的連線後重試。
jouzu-cli-voice-authFailed = 語音驗證失敗。請再次執行 /login shisa 或檢查 SHISA_API_KEY。
jouzu-cli-voice-accessDenied = 語音存取遭到拒絕。你的 Shisa 金鑰需要 shisa/asr-realtime 存取權。
jouzu-cli-voice-connectionRejected = 語音連線遭到拒絕。請檢查服務可用性後重試。
jouzu-cli-voice-connectionFailed = 語音連線失敗。請檢查你的網路與 Shisa 存取權。
jouzu-cli-voice-transcriptionFailed = 語音轉錄失敗。請檢查 Shisa 服務存取權後重試。
jouzu-cli-voice-transcriptInvalid = 語音傳回無效或過大的轉錄。請嘗試較短的錄音。
jouzu-cli-voice-connectionEnded = 語音連線在轉錄完成前結束。請嘗試再次錄音。
jouzu-cli-voice-connectionStartFailed = 語音連線無法啟動。請重試。
jouzu-cli-voice-transcriptInvalidIdentifier = 語音傳回無效的區段識別碼。
jouzu-cli-voice-transcriptInvalidAudioRange = 語音傳回無效的音訊範圍。
jouzu-cli-voice-transcriptInvalidReplacementRange = 語音傳回無效的取代範圍。
jouzu-cli-voice-transcriptTooLarge = 語音轉錄已達文字或區段上限。請錄製較短的段落。
jouzu-cli-voice-commandDescription = 在提示中聽寫；開始、停止、取消或設定語音
jouzu-cli-voice-shortcutDescription = 開始或停止語音聽寫

jouzu-cli-shisa-onboarding-pointConnect = 連線至 Shisa AI 以使用託管模型與語音輸入。
jouzu-cli-shisa-onboarding-pointCredits = 查看可用優惠與適用條件: https://platform.shisa.ai/jouzu
jouzu-cli-shisa-onboarding-question = 要立即連線嗎？[y/N]
jouzu-cli-shisa-onboarding-hint = （或稍後使用 /login shisa）
jouzu-cli-shisa-onboarding-later = 你可以稍後使用 /login shisa 連線。
jouzu-cli-shisa-onboarding-setupChoiceFailed = 無法儲存 Shisa 設定選擇。請檢查 Jouzu 的儲存權限。
jouzu-cli-shisa-onboarding-openLink = 請開啟下方連結並在瀏覽器中核准此裝置。按 Ctrl+C 取消登入。
jouzu-cli-shisa-onboarding-deviceCode = 裝置代碼: { $code }
jouzu-cli-shisa-onboarding-signedIn = 已登入 Shisa AI。
jouzu-cli-shisa-onboarding-cancelled = 已取消 Shisa 登入。
jouzu-cli-shisa-onboarding-couldNotComplete = Shisa 登入無法完成。

jouzu-cli-shisa-signIn-confirmFailed = Shisa 登入已儲存，但確認失敗。請再次登入，以免超過確認期限後失去存取權。
jouzu-cli-shisa-signIn-confirmInterrupted = Shisa 登入已儲存，但確認遭到中斷。請再次登入，以免超過確認期限後失去存取權。
jouzu-cli-shisa-signIn-unexpectedResponse = Shisa 登入傳回未預期的回應。請重新開始登入。
jouzu-cli-shisa-signIn-expired = 登入要求已過期。請重新開始登入。
jouzu-cli-shisa-signIn-declined = 登入要求在瀏覽器中遭到拒絕。請重新開始登入以重試。
jouzu-cli-shisa-signIn-notRecognized = 無法辨識登入要求。請重新開始登入。
jouzu-cli-shisa-signIn-alreadyDelivered = 此登入已交付其 API 金鑰。請開始新的登入以連結此裝置。
jouzu-cli-shisa-signIn-httpFailed = Shisa 登入失敗（HTTP { $status }）。請重新開始登入。
jouzu-cli-shisa-signIn-storageFailed = 無法儲存 Shisa 登入。請檢查 Jouzu 的儲存權限並再次登入。
jouzu-cli-shisa-signIn-platformUnreachable = 無法連線至 Shisa 平台: { $message }
jouzu-cli-shisa-signIn-startFailed = Shisa 平台無法開始登入要求（HTTP { $status }）。
jouzu-cli-shisa-signIn-unexpectedStart = Shisa 平台傳回未預期的登入回應。請重試。
jouzu-cli-shisa-signIn-timedOut = 登入在要求獲得核准前逾時。請重新開始登入。
jouzu-cli-shisa-signIn-cancelled = 已取消登入

jouzu-cli-shisa-logout-busy = Shisa 登入或登出已在執行中。請等待其完成。
jouzu-cli-shisa-logout-couldNotRemove = 無法移除已儲存的 Shisa 認證資訊。請檢查 Jouzu 的儲存權限並重試 /logout shisa。
jouzu-cli-shisa-logout-signedOutLocally = 已在本機登出。請在 Shisa 儀表板中中斷此裝置以撤銷其金鑰。
jouzu-cli-shisa-logout-signedOut = 已登出 Shisa。
jouzu-cli-shisa-logout-serverUnconfirmed = 伺服器撤銷尚未確認。請在 Shisa 儀表板中中斷此裝置以撤銷其金鑰。
jouzu-cli-shisa-logout-envKeyRemains = { $message } SHISA_API_KEY 仍保持設定，但在你再次登入之前，Jouzu 不會在此處理程序中使用 Shisa。若要保持登出，請在重新啟動前取消設定該變數。

jouzu-cli-shisa-refreshFailed = Shisa 模型可用性無法重新整理。請執行 /reload。
jouzu-cli-shisa-signedInRefreshCancelled = 已登入 Shisa；目錄重新整理已取消。請執行 /reload 以載入 Shisa 模型。
jouzu-cli-shisa-signOutFailed = Shisa 登出無法完成。請等待任何登入或登出完成後，再重試 /logout shisa。
jouzu-cli-shisa-signedOutReconnect = 已登出 Shisa。執行 /login shisa 以重新連線。

jouzu-cli-subagent-status-queued = 已排入佇列
jouzu-cli-subagent-status-starting = 正在開始
jouzu-cli-subagent-status-running = 執行中
jouzu-cli-subagent-status-completed = 已完成
jouzu-cli-subagent-status-failed = 失敗
jouzu-cli-subagent-status-cancelled = 已取消
jouzu-cli-subagent-status-interrupted = 已中斷
jouzu-cli-subagent-status-unknown = 不明
jouzu-cli-subagent-roleFallback = 代理程式
jouzu-cli-subagent-runLabel = 執行 { $id }
jouzu-cli-subagent-workspaceLabel = 工作區:
jouzu-cli-subagent-elapsed = 經過 { $minutes } 分 { $seconds } 秒（含佇列時間）
jouzu-cli-subagent-modelIdLabel = 模型 ID:
jouzu-cli-subagent-tokensLabel = 權杖:
jouzu-cli-subagent-cost = 成本: { $amount }
jouzu-cli-subagent-costUnknown = 成本: 不明
jouzu-cli-subagent-costBilled = { $amount } 已計費
jouzu-cli-subagent-costEstimated = { $amount } 估算
jouzu-cli-subagent-costMixed = { $amount }，部分為估算
jouzu-cli-subagent-candidateIdentityLabel = 候選身分:
jouzu-cli-subagent-candidateHeadLabel = 候選 HEAD:
jouzu-cli-subagent-identityStability = 身分穩定性並非檢閱核准。
jouzu-cli-subagent-moreRuns = 還有 { $count } 個執行；請展開或使用 list
jouzu-cli-subagent-noChildRuns = 沒有子執行。
jouzu-cli-subagent-nextOffset = 下一個位移: { $offset }
jouzu-cli-subagent-enabled-on = 子代理開啟
jouzu-cli-subagent-enabled-off = 子代理關閉
jouzu-cli-subagent-placementLabel = 放置位置:
jouzu-cli-subagent-toolsLabel = 工具:
jouzu-cli-subagent-moreRoles = 還有 { $count } 個角色；請展開以檢視
jouzu-cli-subagent-outputPage = 輸出頁面
jouzu-cli-subagent-eventOnPage = { $heading } · 此頁面有 1 個事件
jouzu-cli-subagent-eventsOnPage = { $heading } · 此頁面有 { $count } 個事件
jouzu-cli-subagent-resultLabel = 結果:
jouzu-cli-subagent-assistantLabel = 助理:
jouzu-cli-subagent-messageFallback = 訊息
jouzu-cli-subagent-outputReceived = { $role } · 已收到輸出
jouzu-cli-subagent-result = 結果
jouzu-cli-subagent-toolLabel = 工具: { $tool }
jouzu-cli-subagent-childSessionReady = 子工作階段已就緒
jouzu-cli-subagent-messageLabel = 訊息: { $status }
jouzu-cli-subagent-runEnded = 執行已結束
jouzu-cli-subagent-assignmentLabel = 指派:
jouzu-cli-subagent-event = 事件: { $type }
jouzu-cli-subagent-earlierEvents = 此頁面有 { $count } 個較早的事件
jouzu-cli-subagent-noOutputYet = 尚無輸出。
jouzu-cli-subagent-partialRecords = 預覽中省略了部分記錄。
jouzu-cli-subagent-moreOutput = 還有更多輸出可用。
jouzu-cli-subagent-nextByteOffset = 下一個位元組位移: { $offset }
jouzu-cli-subagent-endOfOutput = 可用輸出的結尾。
jouzu-cli-subagent-messageAccepted = 控制器已接受訊息
jouzu-cli-subagent-deliveryUnconfirmed = 尚未確認已送達子項。
jouzu-cli-subagent-receiptLabel = 收據:
jouzu-cli-subagent-cancellationRequested = 已要求取消子項
jouzu-cli-subagent-noResult = 沒有結果
jouzu-cli-subagent-operationFailed = 子代理作業失敗

jouzu-cli-session-line-noModel = 沒有模型
jouzu-cli-session-line-attention = 需要注意
jouzu-cli-session-status-health = ! 狀態
jouzu-cli-session-status-contextUnknown = ctx ?
jouzu-cli-session-status-detached = 已卸離
jouzu-cli-session-hint-paletteShortcuts = { $select } 模型 · { $cycle } 我的最愛 · { $help } 說明
jouzu-cli-session-dashboard-section-agent = 代理程式
jouzu-cli-session-dashboard-section-job = 作業
jouzu-cli-session-dashboard-section-task = 工作
jouzu-cli-session-dashboard-section-loop = 迴圈
jouzu-cli-session-dashboard-section-goal = 目標
jouzu-cli-session-dashboard-section-prompt = 已排程
jouzu-cli-session-dashboard-section-flow = 流程
jouzu-cli-session-dashboard-attention-result = 未讀結果
jouzu-cli-session-dashboard-attention-input = 需要輸入
jouzu-cli-session-dashboard-attention-recovery = 需要復原
jouzu-cli-session-dashboard-attention-authority = 需要決定
jouzu-cli-session-dashboard-stale = { $status } [過期]
jouzu-cli-session-dashboard-elapsed-seconds = { $count } 秒
jouzu-cli-session-dashboard-elapsed-minutes = { $count } 分
jouzu-cli-session-dashboard-elapsed-hours = { $count } 小時
jouzu-cli-session-dashboard-elapsed-hoursMinutes = { $hours } 小時 { $minutes } 分
jouzu-cli-subagent-commandHint = 使用 /subagents、/subagents show 或 /subagents hide。
jouzu-cli-subagent-dashboardRestored = 儀表板已還原為其儲存的顯示模式。
jouzu-cli-subagent-dashboardHidden = 此工作階段已隱藏儀表板。使用 /subagents show 還原。
jouzu-cli-subagent-paneEnabled = 子代理窗格已啟用；此工作階段有子執行時會顯示。
jouzu-cli-subagent-paneHidden = 子代理窗格已隱藏。使用 /subagents show 顯示。
jouzu-cli-subagent-enabledNotice = 此工作階段已開啟子代理。
jouzu-cli-subagent-disabledNotice = 此工作階段已關閉子代理。已停止排入佇列與執行中的子項；現有變更會保留。
jouzu-cli-subagent-workflowCommandHint = 使用 /workflow、/workflow on、/workflow off 或 /workflow toggle。
jouzu-cli-subagent-settingChangeFailed = 無法變更子代理設定。
jouzu-cli-subagent-workflowStorageUnavailable = Workflow 儲存空間無法使用。
jouzu-cli-subagent-workflowAgentsUnreadable = Workflow: 無法載入 agents.json。啟動代理程式前請先修正設定。
jouzu-cli-subagent-notificationDeliveryFailed = 代理程式通知傳送失敗。請使用 subagent list/read 讀取保留的結果；閒置時重新載入以重試。
jouzu-cli-subagent-rolesDisabledReason = 使用者已為此工作階段停用子代理。請直接作業；只有使用者能重新啟用。
jouzu-cli-subagent-fieldRequired = 子代理 { $op } 需要非空的 { $field }。{ $hint } 請省略不相關的欄位；只有在介面要求時才使用 null。
jouzu-cli-subagent-fieldHint-role = 呼叫 { $command } 並使用傳回的可擔任子項的角色。
jouzu-cli-subagent-fieldHint-runId = 呼叫 { $command } 並使用傳回的執行 ID。
jouzu-cli-subagent-fieldHint-batchId = 使用本次執行中送達之完成結果的 batchId。
jouzu-cli-subagent-fieldHint-task = 在 task 中提供指派或後續工作。
jouzu-cli-subagent-dashboardMore = · 還有 { $count } 個
jouzu-cli-subagent-batchSummary = 代理程式: { $total } 個已完成 — 完成 { $completed }、失敗 { $failed }、取消 { $cancelled }、中斷 { $interrupted }。
jouzu-cli-subagent-batchOmitted = 省略 { $count } 個；使用 subagent list 取得 ID，使用 subagent read 取得輸出。
jouzu-cli-subagent-reviewCandidateWarning = 檢閱候選 { $status }；此結果不構成最終工作區狀態。
jouzu-cli-subagent-workspaceError = 工作區: { $path } { $reason }。請選擇 Jouzu 可存取的現有目錄；不需要重新啟動。
jouzu-cli-subagent-workspaceMissing = 不存在
jouzu-cli-subagent-workspaceInaccessible = 無法存取
jouzu-cli-subagent-workspaceNotDirectory = 不是可存取的目錄
jouzu-cli-subagent-modelUnavailable = 模型: { $selector } 無法使用。請在 Workflow 中選擇可用的模型。
jouzu-cli-subagent-modelAmbiguous = 模型: { $selector } 符合 { $count } 個供應商: { $providers }。請以完整的 provider/model 重試。
jouzu-cli-subagent-modelAmbiguousMore = ，還有 { $count } 個
jouzu-cli-subagent-validationLength = 驗證: { $label } 必須是 1–{ $max } 個字元。
jouzu-cli-subagent-validationLengthMax = 驗證: { $label } 最多只能是 { $max } 個字元。
jouzu-cli-subagent-workflowRequiresSession = Workflow 需要有使用中的工作階段。
jouzu-cli-subagent-sameModelNoSession = 模型: 角色模型是"{ $model }"，但此工作階段未選取模型。請選取模型，或為角色指定明確的 provider/model。
jouzu-cli-subagent-agentDefinitionNotFound = 找不到代理程式定義。
jouzu-cli-subagent-disabledForSession = 此工作階段已關閉子代理。使用者可在 Workflow 中或使用 /workflow on 啟用。
jouzu-cli-subagent-providerInProcess = 模型: 此供應商使用同處理程序擴充功能。請為子代理選擇具有內建 API 的供應商。
jouzu-cli-subagent-sessionChangedBeforeStart = 工作階段在代理程式啟動前已變更。請在此工作階段中重試。
jouzu-cli-subagent-settingChangedBeforeLaunch = 子代理設定在啟動前已變更。請重試指派。
jouzu-cli-subagent-authenticationSignIn = 驗證: 請登入所選的代理程式供應商後重試。
jouzu-cli-subagent-authenticationApiKeyProvider = 驗證: 請為子代理選擇 API 金鑰或權杖供應商。
jouzu-cli-subagent-cacheWarmingSettingsUnreadable = 無法讀取子項的快取預熱設定。重試前請檢查 settings.json。
jouzu-cli-subagent-settingChangeInProgress = 請等待子代理設定變更完成。
jouzu-cli-subagent-parentTranscriptUnavailable = 追蹤: 父工作階段尚無已儲存的文字記錄。
jouzu-cli-subagent-mainPlacementRequired = 請選擇允許用於主工作階段的定義。
jouzu-cli-subagent-mainRoleIdleRequired = 變更主代理程式的角色前，請等待其完成。
jouzu-cli-subagent-roleAuthenticationUnavailable = 模型: 此角色無法使用驗證。
jouzu-cli-subagent-modelArgumentUserOnly = 只有使用者能在 Workflow 中變更子代理模型。請省略 model 引數。
jouzu-cli-subagent-resumeContextOmit = 繼續時會保留其原始內容。請省略僅供啟動使用的欄位 context、entryIds 與 parentContext（或使用 null）。
jouzu-cli-subagent-resumeWorkspaceKeep = 繼續時會保留原始工作區。若要使用其他目錄，請啟動新的代理程式。
jouzu-cli-subagent-offsetNonnegative = 位移必須是非負整數。
jouzu-cli-subagent-operationUnsupported = 請選擇支援的子代理作業。
jouzu-cli-subagent-commandDescription = 開啟子執行；使用 show 或 hide 控制儀表板
jouzu-cli-subagent-workflowCommandDescription = 開啟代理程式與執行；on/off/toggle 控制此工作階段的子代理
jouzu-cli-subagent-callLabel = 子代理 · { $operation }
jouzu-cli-subagent-callPreparing = 正在準備
jouzu-cli-subagent-agentNotRunning = 代理程式已不再執行。
jouzu-cli-subagent-storageRecordUnreadable = 儲存: 無法讀取代理程式記錄。重試前請檢查已儲存的工作階段。
jouzu-cli-subagent-sessionClosed = 此代理程式工作階段已關閉。
jouzu-cli-subagent-agentsOwnedByAnotherProcess = 此工作階段的代理程式由另一個 Jouzu 處理程序控制。開始更多工作前請先關閉它。
jouzu-cli-subagent-invalidRunDirectory = 儲存: 無效的執行目錄。
jouzu-cli-subagent-invalidEventFile = 儲存: 無效的代理程式事件檔。
jouzu-cli-subagent-runNotFoundInSession = 在此父工作階段中找不到代理程式執行。
jouzu-cli-subagent-completionRecordNotFound = 找不到代理程式完成記錄。
jouzu-cli-subagent-readBounds = 讀取: 請使用非負的位元組位移，以及 1–32000 位元組的限制。
jouzu-cli-subagent-readPastEnd = 讀取位移超過代理程式輸出的結尾。
jouzu-cli-subagent-readCharacterBoundary = 讀取位移必須從 UTF-8 字元邊界開始。請使用上一頁的 nextOffset。
jouzu-cli-subagent-childSessionUnavailable = 追蹤: 已儲存的子工作階段無法取得。
jouzu-cli-subagent-taskLength = 工作: 請輸入 1–32000 個字元。
jouzu-cli-subagent-childPlacementRequired = 請選擇可作為子代理執行的角色。
jouzu-cli-subagent-queueFull = 代理程式佇列已滿。請等待工作完成。
jouzu-cli-subagent-resumeParentContextKeep = 繼續時會保留原始父項內容。若要變更，請啟動新的代理程式。
jouzu-cli-subagent-resumeActiveRun = 繼續此代理程式前請先停止或完成它。
jouzu-cli-subagent-resumeIdentityRequired = 繼續需要原始工作區、角色修訂與明確選取的模型。
jouzu-cli-subagent-parentContextUnavailable = 已儲存的父項內容無法取得。
jouzu-cli-subagent-childFollowUpActive = 此子工作階段已有使用中的後續工作。
jouzu-cli-subagent-childSessionMissing = 已儲存的子工作階段無法取得。
jouzu-cli-subagent-parentSnapshotTooLarge = 內容: 父項快照超過 32 MB。請使用 parentContext: false 搭配全新內容或聚焦的拼接。
jouzu-cli-subagent-messageLength = 訊息: 請輸入 1–16000 個字元。
jouzu-cli-subagent-notRunningUseResume = 此代理程式未在執行。後續工作請使用 Resume。
jouzu-cli-subagent-runNotFound = 找不到代理程式執行。
jouzu-cli-subagent-stopIncomplete = 部分子代理無法停止。請檢查 Runs，並為每個使用中的子項重試 Stop。
jouzu-cli-subagent-storageSaveFailed = 儲存代理程式結果時儲存失敗。
jouzu-cli-subagent-lockReleaseFailed = 處理程序鎖定釋放失敗；開始更多代理程式前請重新啟動 Jouzu。{ $detail }
jouzu-cli-subagent-traceBounds = 追蹤: offset 必須是非負的位元組游標，limit 必須是 1–100。
jouzu-cli-subagent-traceKind = 追蹤: 請選擇 all、messages、tools、errors 或 compaction。
jouzu-cli-subagent-traceQuery = 追蹤: 請使用最多 2000 個字元的文字查詢與字串 entryId。
jouzu-cli-subagent-traceNotRegularFile = 追蹤: 工作階段路徑不是一般檔案。
jouzu-cli-subagent-tracePastEnd = 追蹤: offset 超過工作階段的結尾。
jouzu-cli-subagent-traceLineBoundary = 追蹤: offset 必須是 JSONL 行的開頭。請使用上一頁的 nextOffset。
jouzu-cli-subagent-traceMalformedEntry = 追蹤: 位元組 { $offset } 處有格式錯誤的完整 JSONL 項目。請檢查已儲存的工作階段檔案。
jouzu-cli-subagent-traceEntryTooLarge = 追蹤: 有一個項目超過 8 MB 的掃描限制。請直接讀取已儲存的工作階段檔案。
jouzu-cli-subagent-contextMode = 內容: 請選擇 fresh、fork 或 splice。
jouzu-cli-subagent-contextParentLookup = 內容: parentContext 必須是 true 或 false。
jouzu-cli-subagent-contextEntryIdsMode = 內容: entryIds 只在 context: splice 時有效，但此啟動使用 { $mode }。請省略 entryIds，或若介面要求該欄位則傳送 null。除非你打算共用選取的父項項目，否則請勿切換為 splice。
jouzu-cli-subagent-contextSpliceIds = 內容: splice 需要 1–100 個來自使用中父分支的訊息或壓縮項目 ID。呼叫 subagent 並使用 { $command } 取得 ID，然後以這些 ID 重試。若為全新指派，請同時省略 context 與 entryIds（或傳送 null）。

jouzu-cli-flow-stage-contextPreparation = 內容準備
jouzu-cli-flow-stage-modelConversion = 模型轉換
jouzu-cli-flow-input-continueAfterCompaction = 壓縮後繼續
jouzu-cli-flow-input-multiloopResume = 已卸離目標的繼續通知
jouzu-cli-flow-status-blockedOneRequest = 已封鎖: { $count } 個要求未送出。
jouzu-cli-flow-status-blockedManyRequests = 已封鎖: { $count } 個要求未送出。
jouzu-cli-flow-status-requestEndedDuring = 要求在{ $stage }期間結束；未允許任何承載。
jouzu-cli-flow-status-requestEndedBeforeAdmission = 要求在承載允許前結束。未記錄任何傳送；收據未指出原因。
jouzu-cli-flow-status-requiredInputRemovedBeforeSending = 必要的輸入在傳送前被移除或變更。
jouzu-cli-flow-status-requiredContextRemovedBeforeSending = 必要的內容在傳送前被移除或變更。
jouzu-cli-flow-status-requiredInputRemovedDuring = 必要的輸入在{ $stage }期間被移除或變更。
jouzu-cli-flow-status-requiredContextRemovedDuring = 必要的內容在{ $stage }期間被移除或變更。
jouzu-cli-flow-status-commandNotRun = 命令未執行。只有在仍有需要時才再次執行。
jouzu-cli-flow-status-extensionNoticeNotDelivered = 擴充功能通知未送達。不會排入佇列以供重播。
jouzu-cli-flow-status-notQueuedForReplay = 未排入佇列以供重播。只有在仍有需要時才再次提交。
jouzu-cli-flow-status-savedStateBlocksInput = 已儲存的流程狀態仍封鎖此輸入。重設前請執行 /flow details 檢查。
jouzu-cli-flow-status-waitingForRequestBlock = 正在等待上方的要求封鎖解除。
jouzu-cli-flow-status-heldBehindBlocker = 保留在封鎖項之後
jouzu-cli-flow-status-heldInput = 保留的輸入
jouzu-cli-flow-status-inputDetailsUnavailable = 輸入詳細資料無法取得
jouzu-cli-flow-status-taskDetailsUnavailable = 工作: 詳細資料無法取得
jouzu-cli-flow-status-taskLabel = 工作 #{ $id }: { $subject }
jouzu-cli-flow-status-showingEntries = 顯示第 { $from }-{ $to } 項，共 { $total } 項。
jouzu-cli-flow-status-noEntriesOnPage = 第 { $page } 頁沒有項目。
jouzu-cli-flow-status-waitUnmetDeadline = { $unmet } 個未滿足；截止時間剩 { $minutes } 分。
jouzu-cli-flow-status-waitUnmetPastDeadline = { $unmet } 個未滿足；已超過截止時間。
jouzu-cli-flow-status-ageJustNow = 剛剛
jouzu-cli-flow-status-ageMinutes = { $minutes } 分前
jouzu-cli-flow-status-ageHoursMinutes = { $hours } 小時 { $minutes } 分前
jouzu-cli-flow-status-eligibleForAutomation = 符合自動化資格。
jouzu-cli-flow-status-eligibleForAutomationWithStatus = 符合自動化資格；工作狀態: { $status }。
jouzu-cli-flow-status-taskCompleted = 工作已完成。
jouzu-cli-flow-status-taskState = 工作狀態: { $state }
jouzu-cli-flow-status-taskDetailsChanged = 工作詳細資料已變更；流程狀態尚未同步。
jouzu-cli-flow-status-liveWaitOne = { $count } 個即時等待
jouzu-cli-flow-status-liveWaitMany = { $count } 個即時等待
jouzu-cli-flow-status-noLiveWait = 沒有即時等待
jouzu-cli-flow-status-deadlineExpiresIn = 將於 { $duration } 後到期
jouzu-cli-flow-status-deadlinePast = 已超過截止時間
jouzu-cli-flow-status-repairCauseClear = 請修復原因，然後執行 /flow clear 並傳送新訊息。
jouzu-cli-flow-status-resumeNow = 立即繼續: /flow resume
jouzu-cli-flow-status-durationUnderMinute = 不到一分鐘
jouzu-cli-flow-status-durationMinutes = { $minutes } 分
jouzu-cli-flow-status-durationHours = { $hours } 小時
jouzu-cli-flow-status-durationHoursMinutes = { $hours } 小時 { $minutes } 分
jouzu-cli-flow-status-senderExtension = 擴充功能
jouzu-cli-flow-status-customMessage = 自訂訊息
jouzu-cli-flow-status-messageWithNonTextContent = 含有非文字內容的訊息
jouzu-cli-flow-status-stageRequestPreparation = 要求準備
jouzu-cli-flow-status-titleUnavailable = 標題無法取得
jouzu-cli-flow-status-workFallback = 工作
jouzu-cli-flow-status-requestsNotSentHeading = 未送出的要求
jouzu-cli-flow-status-correctCauseThenClear = 請更正回報的原因，然後執行 /flow clear 以釋放已儲存的保留。
jouzu-cli-flow-status-automationAlsoPaused = 自動化也已暫停: { $reason }。單靠 /flow resume 無法解除要求封鎖。
jouzu-cli-flow-status-inputLine = 輸入: { $id }
jouzu-cli-flow-status-moreRequiredInputs = 還有 { $count } 個必要輸入共用此要求。
jouzu-cli-flow-status-requiredContextUnlinked = - 必要內容（未連結任何已提交的訊息）
jouzu-cli-flow-status-reasonLine = 原因: { $reason }
jouzu-cli-flow-status-failureLine = 失敗: { $code }，記錄於 { $recordedAt }
jouzu-cli-flow-status-destinationLine = 目的地: { $provider } / { $model }
jouzu-cli-flow-status-providerFallback = 供應商
jouzu-cli-flow-status-modelFallback = 模型
jouzu-cli-flow-status-requestLine = 要求: { $id }
jouzu-cli-flow-status-retryAfterCorrection = 更正後重試: /flow retry { $id }
jouzu-cli-flow-status-resetPreservesRecords = 重設會保留這些記錄；不會重新傳送失敗的要求。
jouzu-cli-flow-status-blockedRecoveryDecision = 已封鎖: 已儲存的工作需要復原決定。
jouzu-cli-flow-status-turnInProgress = 模型回合正在進行中。
jouzu-cli-flow-status-furtherAutomationPaused = 進一步的自動化已暫停: { $reason }
jouzu-cli-flow-status-pausedLine = 已暫停: { $reason }
jouzu-cli-flow-pause-interrupted = 回合已中斷
jouzu-cli-flow-pause-reopened = 工作階段已重新開啟
jouzu-cli-flow-pause-command = 已透過 { $command } 保留
jouzu-cli-flow-pause-admission = 流程控制受理失敗（{ $code }）
jouzu-cli-flow-pause-provider = 供應商要求失敗
jouzu-cli-flow-pause-providerDetail = 供應商要求失敗（{ $detail }）
jouzu-cli-flow-pause-repeat = 助理反覆執行相同的 { $tool } 呼叫
jouzu-cli-flow-status-resumeAutomation = 使用 /flow resume 繼續自動化，或傳送新訊息。
jouzu-cli-flow-status-otherRecoveryBlockersHeading = 其他復原封鎖項
jouzu-cli-flow-status-statusIncompleteHeading = 狀態不完整
jouzu-cli-flow-status-unreadableState = 無法讀取的狀態尚未清除。執行 /flow runtime 以查看組建詳細資料。
jouzu-cli-flow-status-sentOutcomeUnknownHeading = 已送出，結果不明
jouzu-cli-flow-status-sendAgain = 再次傳送（可能重複工作）: /flow resolve { $id } retry
jouzu-cli-flow-status-doNotResend = 不要重新傳送: /flow resolve { $id } discard
jouzu-cli-flow-status-waitingOnJobsHeading = 正在等待作業
jouzu-cli-flow-status-waitingForDependency = 正在等待 { $dependency }
jouzu-cli-flow-status-moreJobDependencies = 還有 { $count } 個作業相依性。
jouzu-cli-flow-status-cancelWaitOnly = 僅取消等待: /flow cancel { $token }
jouzu-cli-flow-status-undeliveredInputHeading = 未送達的輸入
jouzu-cli-flow-status-workEligibilityHeading = 工作資格
jouzu-cli-flow-status-workLine = 工作: { $id }
jouzu-cli-flow-status-pauseLine = 暫停: /flow pause { $id }
jouzu-cli-flow-status-stopLine = 停止: /flow stop { $id }
jouzu-cli-flow-status-notAttachedHeading = 未附加至此工作階段
jouzu-cli-flow-status-nothingHeld = 沒有保留、扣留、等待或未解決的項目。
jouzu-cli-flow-status-fullIdentifiers = 完整識別碼與控制項: /flow details
jouzu-cli-flow-status-moreEntries = 更多項目: /flow details { $page }
jouzu-cli-flow-status-previousEntries = 先前的項目: /flow details { $page }
jouzu-cli-flow-notice-pauseAfterInterrupt = 流程控制在中斷後暫停。自動化工作會在你下次傳送訊息時繼續。執行 /flow 以查看詳細資料。
jouzu-cli-flow-notice-pauseAfterAdmissionFailure = 流程控制在允許失敗後暫停。待處理的工作會被保留。執行 /flow 查看詳細資料、執行 /flow clear 釋放保留，或執行 /flow reset 重設傳送。
jouzu-cli-flow-notice-pausedAfterReopen = 重新開啟此工作階段後，流程控制已暫停。使用 /flow 檢查；使用 /flow resume 或你的下一則訊息繼續自動化。
jouzu-cli-flow-notice-flowOffHeadline = 流程控制已關閉。
jouzu-cli-flow-notice-flowOnHeadline = 流程控制已再次開啟。
jouzu-cli-flow-notice-flowResetHeadline = 流程控制已重設。
jouzu-cli-flow-notice-flowOffTail = 作業、工作與通道現在會透過各自的傳送路徑執行與回報。
jouzu-cli-flow-notice-flowOnTail = 保留的結果與等待已生效，並會從下一個閒置邊界開始執行。
jouzu-cli-flow-notice-withheldRequestNeedsClear = 扣留的要求仍需要 /flow clear。
jouzu-cli-flow-notice-flowOffCommandUnavailable = 在 /flow on 之後，/flow { $verb } 會再次運作。
jouzu-cli-flow-notice-alreadyPaused = 已暫停: { $reason }。使用 /flow resume 釋放。
jouzu-cli-flow-notice-pausedEveryTurn = 已暫停此工作階段中的每個自動化回合。使用 /flow resume 釋放。
jouzu-cli-flow-notice-resolvedSpent = 已將 { $target } 判定為用盡。其工作在此嘗試中不會再次執行。
jouzu-cli-flow-notice-resolvedUndelivered = 已將 { $target } 判定為未送達。其工作再次符合資格，並可能重複供應商已回應的回合。
jouzu-cli-flow-notice-stoppedWork = 已停止 { $target }。其等待已取消，且不會再為其執行任何自動化回合。其啟動的任何作業會繼續執行。
jouzu-cli-flow-notice-pausedWork = 已暫停 { $target }。其自動化回合會保留，直到 /flow resume { $target }。
jouzu-cli-flow-notice-resumedWork = 已繼續 { $target }。其自動化回合可再次執行。
jouzu-cli-flow-notice-flowClearReleasedOne = 流程清除已釋放 { $count } 個要求保留。收據證據已保留。請傳送新訊息以繼續。
jouzu-cli-flow-notice-flowClearReleasedMany = 流程清除已釋放 { $count } 個要求保留。收據證據已保留。請傳送新訊息以繼續。
jouzu-cli-flow-notice-flowClearReleasedOneReservation = 流程清除已釋放 { $count } 個要求保留，並清除保留項目 { $attemptId }。收據證據已保留。請傳送新訊息以繼續。
jouzu-cli-flow-notice-flowClearReleasedManyReservation = 流程清除已釋放 { $count } 個要求保留，並清除保留項目 { $attemptId }。收據證據已保留。請傳送新訊息以繼續。
jouzu-cli-flow-compaction-label = 壓縮內容
jouzu-cli-flow-message-work = ▶ 工作
jouzu-cli-flow-message-alert = ⚠ 警示
jouzu-cli-flow-registry-rebuilt = 此工作階段的流程登錄與目前版本不相容，已被捨棄。流程狀態已從文字記錄重建。
jouzu-cli-flow-registry-rebuiltSaved = 此工作階段的流程登錄與目前版本不相容，已被捨棄。流程狀態已從文字記錄重建。被捨棄的狀態已儲存至 { $path }。
jouzu-cli-flow-noReply-label = 結束回合而不回覆
jouzu-cli-resume-busyHeadless = 此工作階段正在使用。請執行 jz --fork 並指定工作階段 ID 或路徑，以在副本中繼續。
jouzu-cli-resume-busyTitle = 此工作階段正在使用
jouzu-cli-resume-fork = 分支為新的工作階段
jouzu-cli-resume-cancel = 取消
jouzu-cli-resume-inUse = 使用中
jouzu-cli-resume-needsTerminal = 繼續選單需要互動式終端機。請執行 jz --session 並指定工作階段 ID 或路徑。

jouzu-cli-flow-ownership-busy = 此工作階段分支已由另一個附加項目擁有。
jouzu-cli-flow-ownership-failed = 無法取得流程擁有權。
jouzu-cli-flow-native-editedInput = 已編輯的原生輸入需要新的觀察。
jouzu-cli-flow-native-observationRetained = 無法保留原生輸入觀察。
jouzu-cli-flow-native-queueAdmission = 佇列允許無法完成。
jouzu-cli-flow-native-queueHeld = 已排入佇列的輸入被工作階段原則保留。
jouzu-cli-flow-native-compactionProviderFailed = 壓縮供應商在承載允許前失敗: { $message }
jouzu-cli-flow-native-maintenanceNoAdmission = 維護供應商在未允許承載的情況下傳回。
jouzu-cli-flow-native-providerNoAdmission = 原生供應商在未允許承載的情況下傳回。執行 /flow 以取得復原選項。
jouzu-cli-flow-native-providerFailed = 供應商要求在承載允許前失敗（{ $provider } / { $model }）: { $message }。執行 /flow 以取得復原選項。
jouzu-cli-flow-native-noFailureDescription = 未傳回失敗說明。
jouzu-cli-flow-ingress-hostAdmission = 輸入被主機允許原則保留。
jouzu-cli-flow-ingress-recoveryReconciliation = 輸入正在等待復原協調。
jouzu-cli-flow-ingress-semanticAdmission = 輸入正在等待更新的語意允許。
jouzu-cli-flow-ingress-providerOutcomeUnknown = 供應商結果不明。
jouzu-cli-flow-service-resolvedSpent = 已從 /flow 判定為用盡。
jouzu-cli-flow-service-resolvedUndelivered = 已從 /flow 判定為未送達。
jouzu-cli-flow-ledger-invalidRequestSummary = 無效的要求摘要。
jouzu-cli-flow-ledger-invalidRetiredAttempts = 無效的已淘汰嘗試。
jouzu-cli-flow-ledger-noComposedInput = 沒有已組合的輸入在篩選後留存。
jouzu-cli-flow-ledger-outcomeUnknown = 附加項目遺失後要求結果不明。
jouzu-cli-flow-ledger-requiredFiltered = 必要輸入或完整彙總中繼資料已遭篩選。
jouzu-cli-flow-ledger-handoffCancelled = 未送出的交接已在重新附加時取消。
jouzu-cli-flow-results-label = 讀取完成結果
jouzu-cli-flow-submission-deferredContextCancellation = 延後的內容取消需要移除協調。
jouzu-cli-flow-submission-queueCancellation = 佇列取消需要移除協調。
jouzu-cli-flow-submission-deliveryUnknown = 已送出，但無法得知模型是否收到。
jouzu-cli-flow-submission-unavailable = 輸入未分派且無法送達。請再次提交以執行它。
jouzu-cli-flow-task-continuationSkipped = 已略過工作繼續，因為其工作已變更。
jouzu-cli-flow-wait-label = 等待相依性
jouzu-cli-flow-wait-cancelLabel = 取消相依性等待
jouzu-cli-selfUpdate-lockBusy = 另一個 Jouzu 更新正在執行中
jouzu-cli-flow-message-reviewNote = 完成並不代表檢閱核准。
jouzu-cli-flow-controller-producerInput = 產生者輸入無法取得。
jouzu-cli-flow-controller-producerState = 產生者狀態無法取得。
jouzu-cli-flow-controller-resultInput = 結果輸入無法取得。
jouzu-cli-flow-controller-resultMetadata = 結果中繼資料無法取得。
jouzu-cli-flow-controller-waitDecisionInput = 等待決定輸入無法取得。
jouzu-cli-flow-controller-aggregateCapacity = 彙總中繼資料超過可用容量。
jouzu-cli-flow-controller-resultCapacity = 結果超過剩餘的已組合輸入容量。

jouzu-cli-sessionLabels-status-automaticNaming = 自動命名: { $state }。全域: { $global }；工作階段: { $session }。
jouzu-cli-sessionLabels-status-namingModel = 命名模型: { $model }。
jouzu-cli-sessionLabels-status-sessionNamePane = 工作階段名稱: { $name }。窗格: { $pane }。
jouzu-cli-sessionLabels-status-namingRequests = 命名要求: { $count }/20。
jouzu-cli-sessionLabels-status-globalInvalid = 全域標籤設定無效；在修復設定檔之前會停用命名。
jouzu-cli-sessionLabels-status-revisit = 工作不明確: 請在再完成 { $count } 個使用者回合後重新檢視。
jouzu-cli-sessionLabels-status-runsAfterTurn = 命名會在完成工作回合後執行；繼續時會檢查已儲存的標籤。
jouzu-cli-sessionLabels-command-show = /labels — 顯示狀態與命令。
jouzu-cli-sessionLabels-command-global = /labels global on|off — 儲存全域命名設定。
jouzu-cli-sessionLabels-command-on = /labels on — 使用所選模型啟用命名。
jouzu-cli-sessionLabels-command-off = /labels off — 取消待處理的命名並停止要求。
jouzu-cli-sessionLabels-command-pin = /labels pin — 保護工作階段名稱。
jouzu-cli-sessionLabels-command-auto = /labels auto — 允許自動變更工作階段名稱。
jouzu-cli-sessionLabels-command-panePin = /labels pane pin — 保護此窗格的標題。
jouzu-cli-sessionLabels-command-paneAuto = /labels pane auto — 允許取代此 tmux 窗格的標題。
jouzu-cli-sessionLabels-command-description = 設定自動工作階段名稱與 tmux 窗格標籤
jouzu-cli-sessionLabels-notify-requiresInteractive = 工作階段標籤需要互動式工作階段。
jouzu-cli-sessionLabels-notify-globalUnavailable = 全域標籤設定無法取得。
jouzu-cli-sessionLabels-notify-selectModel = 請先選取模型。
jouzu-cli-sessionLabels-notify-enableBeforePane = 宣告窗格前請先啟用工作階段與全域標籤。
jouzu-cli-sessionLabels-notify-paneUnavailable = 窗格無法取得或由另一個附加項目擁有；標題已保留。
jouzu-cli-sessionLabels-notify-useCommand = 使用 /labels 查看狀態與命令。
jouzu-cli-sessionLabels-value-on = 開啟
jouzu-cli-sessionLabels-value-off = 關閉
jouzu-cli-sessionLabels-value-pinned = 已固定
jouzu-cli-sessionLabels-value-automatic = 自動
jouzu-cli-sessionLabels-value-guarded = 受保護（未知標題會保留）
jouzu-cli-sessionLabels-value-selectedModel = 首次命名要求時所選的模型
jouzu-cli-sessionLabels-value-none = 無

jouzu-cli-settings-dashboardUnreadable = 無法讀取儀表板設定: { $message }
jouzu-cli-tool-fetchUrl-label = Fetch URL
jouzu-cli-tool-searchWeb-label = Search web
jouzu-cli-tool-parentContext-label = Parent Context
jouzu-cli-tool-subagent-label = Subagent
jouzu-cli-camoufox-result-screenshotOmitted = 已省略螢幕擷取畫面: { $size } 超過 { $limit } 的附件限制。請以 screenshot.full_page=false 重試，或降低 screenshot.quality。
jouzu-cli-camoufox-result-screenshotAttached = 螢幕擷取畫面: { $mimeType }，{ $size } 已附加至此結果。
jouzu-cli-presentation-windowTitle = Jouzu - { $workspace }
jouzu-cli-presentation-windowTitle-session = Jouzu - { $session } - { $workspace }
jouzu-cli-presentation-bannerVersion-jouzu = jouzu { $version }
jouzu-cli-presentation-bannerVersion-pi = pi { $version }
jouzu-cli-presentation-status-modelNotSelected = 未選取
jouzu-cli-presentation-status-profileNotApplied = 未套用
jouzu-cli-presentation-status-scopedModelsAll = 全部可用
jouzu-cli-presentation-status-contextUsage = { $tokens }/{ $window } 個權杖（{ $percent }%）
jouzu-cli-presentation-status-heading = Jouzu 工作階段狀態
jouzu-cli-presentation-status-profileApplied = 已套用
jouzu-cli-presentation-status-label-session = 工作階段
jouzu-cli-presentation-status-label-workspace = 工作區
jouzu-cli-presentation-status-label-model = 模型
jouzu-cli-presentation-status-label-profile = 設定檔
jouzu-cli-presentation-status-label-activity = 活動
jouzu-cli-presentation-status-label-context = 上下文
jouzu-cli-presentation-status-label-usage = 用量
jouzu-cli-presentation-status-label-models = 依模型
jouzu-cli-presentation-status-label-work = 工作
jouzu-cli-presentation-status-label-flow = 流程控制
jouzu-cli-presentation-status-label-textguard = TextGuard
jouzu-cli-presentation-status-label-attention = 需要處理
jouzu-cli-presentation-status-label-provider = 供應商
jouzu-cli-presentation-status-label-scopedModels = 限定模型
jouzu-cli-presentation-status-label-runtime = 執行環境
jouzu-cli-presentation-status-started = 開始於 { $time }（{ $age }前）
jouzu-cli-presentation-status-ageUnderMinute = 不到 1 分鐘
jouzu-cli-presentation-status-ageMinutes = { $minutes } 分鐘
jouzu-cli-presentation-status-ageHours = { $hours } 小時 { $minutes } 分鐘
jouzu-cli-presentation-status-ageDays = { $days } 天 { $hours } 小時
jouzu-cli-presentation-status-gitClean = 無變更
jouzu-cli-presentation-status-gitChanged = 有未提交的變更
jouzu-cli-presentation-status-thinking = 思考 { $level }
jouzu-cli-presentation-status-unknown = 未知
jouzu-cli-presentation-status-prompts = { $count ->
    [one] { $count } 則提示
   *[other] { $count } 則提示
}
jouzu-cli-presentation-status-responses = { $count ->
    [one] { $count } 則回覆
   *[other] { $count } 則回覆
}
jouzu-cli-presentation-status-toolCalls = { $count ->
    [one] { $count } 次工具呼叫
   *[other] { $count } 次工具呼叫
}
jouzu-cli-presentation-status-compactions = { $count ->
    [one] { $count } 次壓縮
   *[other] { $count } 次壓縮
}
jouzu-cli-presentation-status-subagentRuns = { $count ->
    [one] { $count } 次子代理執行
   *[other] { $count } 次子代理執行
}
jouzu-cli-presentation-status-tokensIn = 輸入 { $tokens }
jouzu-cli-presentation-status-tokensOut = 輸出 { $tokens }
jouzu-cli-presentation-status-tokensInCached = 輸入 { $tokens }（快取 { $percent }%）
jouzu-cli-presentation-status-profileValue = { $id }（{ $state }）
jouzu-cli-presentation-status-usageIncomplete = { $count ->
    [one] （{ $count } 筆紀錄缺少用量）
   *[other] （{ $count } 筆紀錄缺少用量）
}
jouzu-cli-presentation-status-agentsActive = { $count ->
    [one] { $count } 個子代理執行中
   *[other] { $count } 個子代理執行中
}
jouzu-cli-presentation-status-jobsRunning = { $count ->
    [one] { $count } 個背景工作執行中
   *[other] { $count } 個背景工作執行中
}
jouzu-cli-presentation-status-tasksOpen = { $total } 個任務中 { $open } 個未完成
jouzu-cli-presentation-status-automatedWork = { $count ->
    [one] { $count } 項自動化工作進行中
   *[other] { $count } 項自動化工作進行中
}
jouzu-cli-presentation-status-sessionName = 「{ $name }」
jouzu-cli-presentation-status-waits = { $count ->
    [one] { $count } 個等待
   *[other] { $count } 個等待
}
jouzu-cli-presentation-status-suspended = { $count } 項已暫停或停止
jouzu-cli-presentation-status-workIdle = 沒有正在執行或排隊的工作
jouzu-cli-presentation-status-flowOn = 開啟
jouzu-cli-presentation-status-flowOff = 關閉
jouzu-cli-presentation-status-attentionHeld = { $count ->
    [one] { $count } 則保留的訊息
   *[other] { $count } 則保留的訊息
}
jouzu-cli-presentation-status-attentionRetryable = { $count ->
    [one] { $count } 個已保留的要求
   *[other] { $count } 個已保留的要求
}
jouzu-cli-presentation-status-attentionUncertain = { $count ->
    [one] { $count } 個結果不明的回合
   *[other] { $count } 個結果不明的回合
}
jouzu-cli-presentation-status-attentionUnaccountable = { $count ->
    [one] { $count } 項此工作階段無權處理的工作
   *[other] { $count } 項此工作階段無權處理的工作
}
jouzu-cli-presentation-status-attentionTextguard = { $count ->
    [one] { $count } 項 TextGuard 審查待處理
   *[other] { $count } 項 TextGuard 審查待處理
}
jouzu-cli-presentation-status-attentionAgentResults = { $count ->
    [one] { $count } 個子代理結果尚未送達
   *[other] { $count } 個子代理結果尚未送達
}
jouzu-cli-presentation-status-attentionJobResults = { $count ->
    [one] { $count } 個工作結果尚未送達
   *[other] { $count } 個工作結果尚未送達
}
jouzu-cli-presentation-status-runtimeValue = Jouzu { $jouzu } · Pi { $pi }
jouzu-cli-presentation-command-statusDescription = 顯示工作階段詳情、用量和正在執行的工作
jouzu-cli-classicHost-mcpUnavailable = 此工作階段未啟用內建的 Model Context Protocol (MCP) 連線。請改用 Jouzu 的檔案與網頁工具。
jouzu-cli-keybindings-action-conflictDetail = ；與 { $action } 衝突
jouzu-cli-keybindings-action-currentDetail = ；目前為 { $binding }
jouzu-cli-keybindings-lockBusy = 另一個按鍵綁定作業正在進行中
jouzu-cli-profile-lockBusy = 另一個設定檔作業正在進行中
jouzu-cli-processLock-busy = 處理程序鎖定由另一個處理程序持有: { $path }
jouzu-cli-processLock-unavailable = 無法取得處理程序鎖定: { $path }
jouzu-cli-runtime-patchDiffers = { $package }: 必要的流程修補在 { $path } 有所不同。請修復安裝並重新啟動；執行 /flow runtime 以查看路徑。
jouzu-cli-runtime-patchUnavailable = 執行階段修補診斷無法取得。請修復安裝以還原 /flow runtime 檢查。
jouzu-cli-runtime-running = 執行中的 Jouzu { $version }
jouzu-cli-runtime-pi = Pi { $version }
jouzu-cli-runtime-started = 啟動於 { $started }
jouzu-cli-runtime-installed = 已安裝的 Jouzu { $version }
jouzu-cli-runtime-versionUnavailable = 無法取得
jouzu-cli-runtime-installedDiffers = 已安裝的組建不同。請重新啟動 Jouzu 以載入它。
jouzu-cli-runtime-summary = 執行階段: Jouzu { $version } · Pi { $pi }
jouzu-cli-runtime-reportHeading = 啟動時擷取的套件路徑與 SHA-256 雜湊:
jouzu-cli-runtime-buildChanged = 已安裝的 Jouzu 組建已變更。請重新啟動 Jouzu 以載入它；/flow runtime 會顯示執行中與已安裝的版本。
jouzu-cli-runtime-restartAvailable = · 可重新啟動
jouzu-cli-compaction-outcome = 已應代理程式要求壓縮內容。較早的訊息仍可搜尋。
jouzu-cli-compaction-outcome-piVcc = 已應代理程式要求壓縮內容（pi-vcc 摘要）。較早的訊息仍可搜尋。
jouzu-cli-compaction-continueFailed = 壓縮後無法繼續: { $message }
jouzu-cli-releaseExtensions-disabledTools = 已停用的工具: { $tools }。
jouzu-cli-releaseExtensions-unavailable = 選用擴充功能 { $package }@{ $version } 無法取得。{ $tools } { $error } 執行 `jz doctor` 以查看詳細資料。
jouzu-cli-releaseExtensions-requiredUnavailable = 版本擁有的擴充功能無法取得: { $errors }
jouzu-cli-releaseExtensions-warning = Jouzu 警告: { $message }
jouzu-cli-releaseExtensions-conflict-one = 與 Jouzu 版本擁有的工具"{ $tool }"衝突；請使用 `jz config` 停用此擴充功能或其套件
jouzu-cli-releaseExtensions-conflict-many = 與 Jouzu 版本擁有的工具 { $tools } 衝突；請使用 `jz config` 停用此擴充功能或其套件
jouzu-cli-flow-runtimeError = Jouzu 流程控制: { $message }
jouzu-cli-flow-runtimeDiagnosticsUnavailable = 此工作階段無法取得執行階段診斷。
