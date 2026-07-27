import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from "react";

export type Locale = "zh-CN" | "en-US";

export const DEFAULT_LOCALE: Locale = "zh-CN";
export const LOCALE_STORAGE_KEY = "parallel-codex.desktop.locale";

const englishMessages = {
  "对话": "Chat",
  "打开工作区": "Open workspace",
  "打开或创建工程": "Open or create project",
  "新建工程": "New project",
  "打开已有工程": "Open existing project",
  "新建空工程或打开已有工程后即可开始。": "Create an empty project or open an existing one to get started.",
  "选择工程": "Choose a project",
  "代码和文件所在的位置；也可以从空文件夹开始。": "Where your code and files live; an empty folder is fine.",
  "最近使用": "Recent",
  "还没有工程": "No projects yet",
  "打开或创建工程后即可开始。": "Open or create a project to get started.",
  "显示 {visible}/{total} 个任务": "Showing {visible} of {total} tasks",
  "刚刚": "just now",
  "1 分钟前": "1 minute ago",
  "{count} 分钟前": "{count} minutes ago",
  "1 小时前": "1 hour ago",
  "{count} 小时前": "{count} hours ago",
  "1 天前": "1 day ago",
  "{count} 天前": "{count} days ago",
  "1 次执行": "1 run",
  "{count} 次执行": "{count} runs",
  "主对话": "Main chat",
  "主": "M",
  "法": "J",
  "实": "A",
  "审": "C",
  "{role}：{selection}；打开角色配置": "{role}: {selection}; open role configuration",
  "需要处理": "Needs attention",
  "请求已排队": "Request queued",
  "正在停止请求": "Stopping request",
  "正在路由请求": "Routing request",
  "Worker 正在运行": "Worker running",
  "正在理解你的请求": "Understanding your request",
  "正在理解需求": "Understanding the request",
  "正在编写代码": "Writing code",
  "正在检查结果": "Checking the result",
  "正在编写": "Writing",
  "正在检查": "Checking",
  "等待开始": "Waiting to start",
  "准备开始": "Ready to start",
  "任务已完成": "Task completed",
  "任务已暂停": "Task paused",
  "正在执行": "Running",
  "就绪": "Ready",
  "工程": "Project",
  "执行": "Execution",
  "记录": "Activity",
  "执行详情": "Execution details",
  "第 {turn} 轮": "Turn {turn}",
  "第 {turn} 次请求": "Request {turn}",
  "工作区 Diff": "Workspace Diff",
  "工作区变更": "Workspace changes",
  "没有可用的变更来源": "No change sources available",
  "运行 Worker 或刷新后即可加载变更。": "Run a Worker or refresh to load changes.",
  "工作区没有变更": "Workspace has no changes",
  "可选择一次 Worker 执行查看它记录的补丁。": "Select a Worker run to view its recorded patch.",
  "{label} 没有记录补丁": "{label} did not record a patch",
  "该 Worker 未在其隔离工作区中产生文件变更。": "This Worker did not produce file changes in its isolated workspace.",
  "正在连接原生会话...": "Connecting to native session...",
  "连接中": "Connecting",
  "返回 Worker 日志": "Back to Worker logs",
  "正在启动终端": "Starting terminal",
  "退出码 {code}": "Exit code {code}",
  "已退出": "Exited",
  "Diff 来源": "Diff source",
  "仅显示前 2 MiB": "Showing first 2 MiB only",
  "将 Diff 附加到对话": "Attach Diff to chat",
  "{count} 个文件": "{count} files",
  "刷新 Diff": "Refresh Diff",
  "无法加载变更": "Unable to load changes",
  "重试": "Retry",
  "正在加载变更": "Loading changes",
  "将文件附加到对话": "Attach file to chat",
  "将 {path} 附加到对话": "Attach {path} to chat",
  "架构范围": "Architecture scope",
  "视图": "View",
  "已过期": "Stale",
  "架构记忆 v{revision}": "Architecture memory v{revision}",
  "架构记忆版本": "Architecture memory version",
  "当前记忆": "Current memory",
  "v{revision} · {date} · {count} 个节点": "v{revision} · {date} · {count} nodes",
  "共 {count} 个版本": "{count} versions",
  "刷新架构": "Refresh architecture",
  "返回当前架构": "Return to current architecture",
  "正在显示最近一次有效模型": "Showing the latest valid model",
  "正在查看架构记忆 v{revision}": "Viewing architecture memory v{revision}",
  "这是已保存的历史快照，使用前请与当前工程核对。": "This is a saved historical snapshot. Verify it against the current project before use.",
  "工程已变化，正在显示上次架构记忆": "Project files changed; showing the previous architecture memory",
  "架构源文件缺失，正在显示上次架构记忆": "Architecture source is missing; showing the previous architecture memory",
  "架构源文件无效，正在显示上次有效记忆": "Architecture source is invalid; showing the latest valid memory",
  "当前没有任务": "No task selected",
  "选择或创建任务后即可查看执行拓扑。": "Select or create a task to view the execution topology.",
  "尚无工程架构模型": "No project architecture model yet",
  "当前工作区中未找到工程架构源文件。": "No project architecture source was found in this workspace.",
  "分析工程": "Analyze project",
  "重新分析工程": "Re-analyze project",
  "架构不可用": "Architecture unavailable",
  "没有生成可渲染的视图。": "No renderable view was generated.",
  "架构节点详情": "Architecture node details",
  "节点详情": "Node details",
  "选择节点以查看详情": "Select a node to view details",
  "附加上下文": "Attach context",
  "询问 Agent": "Ask Agent",
  "打开计划": "Open plan",
  "打开 Worker": "Open Worker",
  "关系": "Relationships",
  "暂无": "None",
  "正在加载架构": "Loading architecture",
  "当前版本": "Current",
  "历史版本": "Historical",
  "工程已变化": "Project changed",
  "源文件缺失": "Source missing",
  "源文件无效": "Source invalid",
  "缺失": "Missing",
  "无效": "Invalid",
  "错误": "Error",
  "全部工作区": "All workspaces",
  "控制中心": "Control center",
  "更新于 {time}": "Updated {time}",
  "正在加载实时状态": "Loading live status",
  "打开": "Open",
  "新建": "New",
  "刷新控制中心": "Refresh control center",
  "关闭控制中心": "Close control center",
  "工作区摘要": "Workspace summary",
  "工作区": "Workspace",
  "活动请求": "Active requests",
  "未归档任务": "Unarchived tasks",
  "Worker 记录": "Worker records",
  "正在读取工作区状态": "Reading workspace status",
  "正在运行": "Running",
  "当前没有正在运行的请求。": "No requests are currently running.",
  "停止请求": "Stop request",
  "停止 {target}": "Stop {target}",
  "请求": "request",
  "来自本地 Daemon 的实时状态": "Live status from the local daemon",
  "当前焦点": "Current focus",
  "历史": "History",
  "角色": "Roles",
  "当前": "Current",
  "不可用": "Unavailable",
  "{count} 个任务": "{count} tasks",
  "{count} 条 Worker 记录": "{count} Worker records",
  "路由请求": "Routing request",
  "任务重试": "Task retry",
  "对话已重命名": "Conversation renamed",
  "任务已重命名": "Task renamed",
  "工作区历史": "Workspace history",
  "会话管理": "Session manager",
  "关闭": "Close",
  "会话类型": "Session type",
  "任务": "Tasks",
  "已归档": "Archived",
  "已开始新对话": "New conversation started",
  "新建对话": "New conversation",
  "正在加载会话": "Loading sessions",
  "{requests} 次请求 · {sessions} 个原生会话 · {time}": "{requests} requests · {sessions} native sessions · {time}",
  "继续对话": "Continue conversation",
  "对话已恢复": "Conversation restored",
  "重命名对话": "Rename conversation",
  "取消归档对话": "Unarchive conversation",
  "归档对话": "Archive conversation",
  "对话已归档": "Conversation archived",
  "导出对话": "Export conversation",
  "对话已导出": "Conversation exported",
  "{turns} 轮对话 · {workers} 条 Worker 记录 · {time}": "{turns} chat turns · {workers} Worker records · {time}",
  "打开任务": "Open task",
  "重命名任务": "Rename task",
  "取消归档任务": "Unarchive task",
  "归档任务": "Archive task",
  "任务已恢复": "Task restored",
  "任务已归档": "Task archived",
  "导出任务": "Export task",
  "任务已导出": "Task exported",
  "当前视图没有会话": "No sessions in the current view",
  "会话标题": "Session title",
  "保存": "Save",
  "取消": "Cancel",
  "未知时间": "Unknown time",
  "架构": "Architecture",
  "计划": "Plan",
  "活动": "Activity",
  "已添加上下文": "Context added",
  "已更新": "Updated",
  "正在启动本地工作区": "Starting local workspace",
  "角色配置已更新": "Role configuration updated",
  "隐藏任务导航": "Hide task navigation",
  "显示任务导航": "Show task navigation",
  "并行任务": "Parallel task",
  "简单任务": "Simple task",
  "工作区对话": "Workspace chat",
  "管理会话": "Manage sessions",
  "配置角色": "Configure roles",
  "刷新": "Refresh",
  "切换到 English": "Switch to English",
  "切换到中文": "Switch to Chinese",
  "下次执行的角色配置": "Role configuration for the next run",
  "执行目标": "Execution targets",
  "配置范围": "Configuration scope",
  "下次请求": "Next request",
  "当前任务": "Current task",
  "后续任务": "Future tasks",
  "提供方": "Provider",
  "模型": "Model",
  "默认模型": "Default model",
  "自定义": "Custom",
  "重置": "Reset",
  "应用": "Apply",
  "仅使用一次，执行后自动清除。": "Use once, then clear automatically.",
  "用于当前任务的重试和后续轮次。": "Use for retries and later turns in the current task.",
  "作为所有工作区中新任务的默认配置。": "Use as the default for new tasks in every workspace.",
  "新建请求": "New request",
  "快速问答与新请求": "Quick questions and new requests",
  "搜索任务": "Search tasks",
  "清除搜索": "Clear search",
  "没有匹配的任务": "No matching tasks",
  "暂无任务历史": "No task history",
  "任务视图": "Task views",
  "进度": "Progress",
  "变更": "Changes",
  "选择任务后才能打开此视图": "Select a task to open this view",
  "当前轮次": "Current turn",
  "显示当前轮次": "Show current turn",
  "显示历史执行": "Show run history",
  "第 {run}/{total} 次": "Run {run}/{total}",
  "{workers} 个 Worker · {runs} 次执行": "{workers} Workers · {runs} runs",
  "{count} 个运行中": "{count} running",
  "当前轮次有 {workers} 个 Worker，{runs} 次执行": "Current turn has {workers} Workers and {runs} runs",
  "当前轮次没有 Worker": "No Workers in the current turn",
  "暂无历史执行": "No run history",
  "{label} · {turn}有 {workers} 个 Worker · {runs} 次执行 · 共 {total} 次": "{label} · {turn}: {workers} Workers · {runs} runs · {total} total",
  "{label} · {turn}有 {visible} 次执行 · 共 {total} 次": "{label} · {turn}: {visible} runs · {total} total",
  "返回 {title}": "Back to {title}",
  "继续 {title}": "Continue {title}",
  "{action}检查器（{shortcut}）": "{action} inspector ({shortcut})",
  "打开检查器": "Open inspector",
  "调整检查器宽度": "Resize inspector",
  "检查器": "Inspector",
  "检查器视图": "Inspector views",
  "{label}已在主面板打开": "{label} is open in the main pane",
  "关闭检查器": "Close inspector",
  "你想做什么？": "What would you like to do?",
  "告诉我你想完成什么": "What would you like to build or change?",
  "起步请求": "Starter requests",
  "解释这个工程": "Explain this project",
  "查找并修复一个问题": "Find and fix a bug",
  "实现一个功能并运行测试": "Implement a feature and run tests",
  "帮我看懂这个工程": "Help me understand this project",
  "帮我修复一个问题": "Help me fix a problem",
  "帮我实现一个功能": "Help me build a feature",
  "从零创建一个小项目": "Create a small project from scratch",
  "任务进度": "Task progress",
  "理解需求": "Understand",
  "编写代码": "Build",
  "检查结果": "Check",
  "完成": "Done",
  "工作内容": "Work items",
  "正在处理": "In progress",
  "还没有拆分具体工作": "No work items yet",
  "已回答": "Answered",
  "处理中": "Processing",
  "暂无最终回复": "No final response yet",
  "任务输入框": "Task composer",
  "任务需要处理": "Task needs attention",
  "你的想法或问题": "Your idea or question",
  "描述你的需求": "Describe what you need",
  "已附加上下文": "Attached context",
  "移除上下文": "Remove context",
  "移除 {label}": "Remove {label}",
  "消息": "Message",
  "继续追问、调整方向或添加功能": "Continue, change direction, or add a feature",
  "向 Parallel Codex 发消息": "Message Parallel Codex",
  "继续说明你希望调整的内容": "Describe what you would like to adjust",
  "描述你想实现或修改的内容": "Describe what you want to build or change",
  "发送": "Send",
  "上下文": "Context",
  "对话轮次": "Chat turns",
  "当前工作树": "Current working tree",
  "{role} 补丁": "{role} patch",
  "文件": "File",
  "附加文件": "Attach file",
  "你": "You",
  "已恢复轮次": "Recovered turn",
  "消息上下文": "Message context",
  "功能计划": "Feature plan",
  "已通过 {approved}/{total}": "Approved {approved}/{total}",
  "{count} 项需要处理": "{count} need attention",
  "{count} 个过期检查点": "{count} stale checkpoints",
  "已通过功能": "Approved features",
  "重试任务": "Retry task",
  "任务状态：{taskState}；记录的功能状态：{featureState}": "Task: {taskState}; recorded feature state: {featureState}",
  "默认": "Default",
  "{count} 条发现": "{count} findings",
  "记录状态：{state}": "Recorded state: {state}",
  "前置：{dependencies}": "Depends on: {dependencies}",
  "继续功能": "Resume feature",
  "暂停功能": "Pause feature",
  "取消功能": "Cancel feature",
  "尚未生成执行计划": "No execution plan yet",
  "法官还没有为当前任务拆分功能计划。": "The Judge has not split this task into a feature plan yet.",
  "已恢复": "Resumed",
  "继续使用此前的原生 Agent 会话": "Continuing the previous native Agent session",
  "执行记录": "Run history",
  "显示 {visible}/{total} 次 Worker 执行": "Showing {visible} of {total} Worker runs",
  "跳转到轮次": "Jump to turn",
  "Worker 轮次": "Worker turn",
  "全部轮次 · {count} 次执行": "All turns · {count} runs",
  "轮次 {turn}": "Turn {turn}",
  "功能": "Feature",
  "阶段": "Phase",
  "请选择 Worker": "Select a Worker",
  "Worker 输出格式": "Worker output format",
  "渲染 Markdown": "Render Markdown",
  "显示原始输出": "Show raw output",
  "原始": "Raw",
  "搜索 Worker 输出": "Search Worker output",
  "搜索当前已加载输出": "Search loaded output",
  "在更早输出中继续查找": "Search earlier output",
  "更早": "Earlier",
  "上一个匹配": "Previous match",
  "下一个匹配": "Next match",
  "关闭搜索": "Close search",
  "将 Worker 附加到对话": "Attach Worker to chat",
  "继续会话 {session}": "Resume session {session}",
  "接入": "Attach",
  "等待输出...": "Waiting for output...",
  "正在加载": "Loading",
  "加载更早": "Load earlier",
  "较早输出未载入": "Earlier output is not loaded",
  "跳转到最新输出": "Jump to latest output",
  "最新": "Latest",
  "任务活动": "Task activity",
  "{count} 条事件 · 最新优先": "{count} events · newest first",
  "暂无活动": "No activity",
  "任务事件会随着编排推进显示在这里。": "Task events will appear here as orchestration progresses.",
  "请求错误": "Request error",
  "关闭错误": "Dismiss error",
  "正在检查 Agent 环境": "Checking Agent setup",
  "确认本机命令、工作区权限和网络配置。": "Checking local commands, workspace permissions, and network settings.",
  "Agent 尚未准备好": "Agents need setup",
  "需要完成设置": "Setup needed",
  "完成以下设置后，受影响的 Agent 任务即可运行。": "Complete these items to run the affected Agent tasks.",
  "重新检查": "Check again",
  "复制安装命令": "Copy install command",
  "安装命令已复制": "Install command copied",
  "Codex 尚未登录": "Codex is not signed in",
  "登录 Codex": "Sign in to Codex",
  "等待浏览器登录": "Waiting for browser sign-in",
  "在浏览器中完成 Codex 登录": "Finish Codex sign-in in your browser",
  "浏览器已打开。确认页面地址属于 OpenAI，然后输入下面的登录码。": "A browser window is open. Confirm the page belongs to OpenAI, then enter the code below.",
  "复制登录码": "Copy sign-in code",
  "登录码已复制": "Sign-in code copied",
  "重新打开登录页": "Reopen sign-in page",
  "Codex 登录成功": "Codex sign-in complete",
  "Codex 已经登录": "Codex is already signed in",
  "Codex 登录失败，请重试。": "Codex sign-in failed. Please try again.",
  "复制后打开系统的“终端”应用，粘贴并按回车。": "Then open the system Terminal app, paste the command, and press Return.",
  "不安装 Claude 也可以继续": "You can continue without installing Claude",
  "让所有步骤都由 Codex 完成，之后仍可随时修改。": "Let Codex handle every role. You can change this later.",
  "仅使用 Codex（推荐）": "Use Codex only (recommended)",
  "正在切换...": "Switching...",
  "高级设置": "Advanced settings",
  "已切换为仅使用 Codex": "Codex-only mode enabled",
  "请先等待当前任务结束或停止任务，再切换运行方式。": "Wait for the current task to finish or stop it before changing how Agents run.",
  "Codex 尚未安装，完成安装并登录后再试。": "Codex is not installed yet. Install it, sign in, and try again.",
  "工作区不可写": "Workspace is not writable",
  "{name} 命令未安装": "{name} is not installed",
  "缺少环境变量 {name}": "Environment variable {name} is missing",
  "{name} 与当前配置不兼容": "{name} is incompatible with the current configuration",
  "配置的代理无法连接": "The configured proxy is unreachable",
  "运行环境检查失败": "The setup check failed",
  "详情": "Details",
  "停止": "Stop",
  "快速问答": "Quick answers",
  "需求梳理与验收": "Requirements and acceptance",
  "功能实现": "Feature implementation",
  "审查与验证": "Review and verification",
  "已恢复会话": "Session resumed",
  "过期检查点": "Stale checkpoint",
  "已中断": "Interrupted",
  "当前任务仍在运行。请先停止任务或等待结束，再修改其角色配置。": "This task is still running. Stop it or wait for it to finish before changing its role configuration.",
  "集成验收": "Integration verification",
  "需求规划": "Requirements planning",
  "实现阶段": "Implementation phase",
  "主智能体": "Main",
  "法官": "Judge",
  "实现者": "Actor",
  "审查者": "Critic",
  "监督器": "Supervisor",
  "已创建": "Created",
  "已路由": "Routed",
  "排队中": "Queued",
  "启动中": "Starting",
  "运行中": "Running",
  "等待中": "Waiting",
  "需求梳理中": "Planning",
  "等待结对": "Waiting for pair",
  "实现中": "Implementing",
  "实现完成": "Implementation complete",
  "审查中": "Reviewing",
  "审查完成": "Review complete",
  "需要修改": "Revision needed",
  "集成中": "Integrating",
  "验收中": "Verifying",
  "已通过": "Approved",
  "已完成": "Completed",
  "已暂停": "Paused",
  "失败": "Failed",
  "已取消": "Cancelled",
  "正在停止": "Stopping",
  "Worker": "Worker"
} as const;

export type TranslationKey = keyof typeof englishMessages;
export type TranslationValues = Record<string, string | number>;
export type Translator = ((key: TranslationKey, values?: TranslationValues) => string) & {
  locale: Locale;
};

export interface LocaleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface I18nContextValue {
  locale: Locale;
  setLocale(locale: Locale): void;
  toggleLocale(): void;
  t: Translator;
}

const I18nContext = createContext<I18nContextValue | null>(null);
const browserRuntime = globalThis as typeof globalThis & {
  localStorage?: LocaleStorage;
  document?: { documentElement: { lang: string } };
};

export function normalizeLocale(value: string | null | undefined): Locale {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "en" || normalized === "en-us" || normalized?.startsWith("en-")) {
    return "en-US";
  }
  if (normalized === "zh" || normalized === "zh-cn" || normalized?.startsWith("zh-")) {
    return "zh-CN";
  }
  return DEFAULT_LOCALE;
}

export function loadLocale(storage: LocaleStorage | null | undefined): Locale {
  return normalizeLocale(storage?.getItem(LOCALE_STORAGE_KEY));
}

export function saveLocale(storage: LocaleStorage | null | undefined, locale: Locale): void {
  storage?.setItem(LOCALE_STORAGE_KEY, locale);
}

export function nextLocale(locale: Locale): Locale {
  return locale === "zh-CN" ? "en-US" : "zh-CN";
}

export function translate(
  locale: Locale,
  key: TranslationKey,
  values: TranslationValues = {}
): string {
  const template = locale === "en-US" ? englishMessages[key] : key;
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (placeholder, name: string) => (
    values[name] === undefined ? placeholder : String(values[name])
  ));
}

export function createTranslator(locale: Locale): Translator {
  return Object.assign(
    (key: TranslationKey, values?: TranslationValues) => translate(locale, key, values),
    { locale }
  );
}

export const defaultTranslator = createTranslator(DEFAULT_LOCALE);

export function localizedToken(t: Translator, value: string): string {
  const key = tokenTranslationKeys[value];
  return key ? t(key) : value.replace(/[_-]+/g, " ");
}

export function I18nProvider({
  children,
  storage
}: {
  children: ReactNode;
  storage?: LocaleStorage | null;
}) {
  const resolvedStorage = storage ?? browserRuntime.localStorage ?? null;
  const [locale, setLocaleState] = useState<Locale>(() => loadLocale(resolvedStorage));
  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    saveLocale(resolvedStorage, next);
  }, [resolvedStorage]);
  const toggleLocale = useCallback(() => {
    setLocaleState((current) => {
      const next = nextLocale(current);
      saveLocale(resolvedStorage, next);
      return next;
    });
  }, [resolvedStorage]);
  const t = useMemo(() => createTranslator(locale), [locale]);

  useEffect(() => {
    if (browserRuntime.document) browserRuntime.document.documentElement.lang = locale;
  }, [locale]);

  const value = useMemo<I18nContextValue>(() => ({
    locale,
    setLocale,
    toggleLocale,
    t
  }), [locale, setLocale, t, toggleLocale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (!context) throw new Error("useI18n must be used inside I18nProvider");
  return context;
}

const tokenTranslationKeys: Record<string, TranslationKey> = {
  main: "主智能体",
  judge: "法官",
  actor: "实现者",
  critic: "审查者",
  supervisor: "监督器",
  worker: "Worker",
  created: "已创建",
  routed: "已路由",
  queued: "排队中",
  starting: "启动中",
  running: "运行中",
  waiting: "等待中",
  judging: "需求梳理中",
  ready_for_pair: "等待结对",
  actor_running: "实现中",
  actor_done: "实现完成",
  critic_running: "审查中",
  critic_done: "审查完成",
  revision_needed: "需要修改",
  integrating: "集成中",
  verifying: "验收中",
  approved: "已通过",
  done: "已完成",
  completed: "已完成",
  paused: "已暂停",
  failed: "失败",
  cancelled: "已取消",
  cancelling: "正在停止"
};
