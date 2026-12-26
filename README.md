# 墨卷刷题 (Mojuan Quiz)

> 纯前端、零构建、打开即用的文档智能转交互刷题工具 —— 拖入 Word (`.docx`) / PDF / TXT 或直接粘贴题库，自动识别单选、多选、判断、答案与**逐项解析**，支持错题本、收藏夹、模拟考试与账号云端同步。

## 核心特性

- **多格式智能解析**
  - **Word (`.docx`)**：纯原生浏览器端 ZIP + XML 解压解析，零第三方依赖，离线可用，支持高亮/标红选项辅助识别
  - **PDF (`.pdf`)**：基于坐标的行重组引擎，自动过滤封面与页码，兼容跨页断行与同行多选项
  - **TXT / 粘贴文本**：老式 `.doc` 文档全选复制粘贴即可秒转题库
  - **高容错排版适配**：
    - 答案与逐项解析位于选项下方（支持 `A项：` / `A.` / `选项A：` 及行内分号串联解析，答题后直接贴在对应选项下方展示）
    - 答案位于题干末尾（如 `……是：D`、`……是 AC`、`……是：B、E`）或折行于题干下方
    - 答案嵌在题干括号或下划线内（如 `（ A ）`、`_D_____`），自动挖空防剧透
  - **导入前预览与纠错**：自动标黄缺失答案或异常题目，支持一键补选答案、详细编辑与删除后再入库

- **沉浸式刷题体验**
  - **四种刷题模式**：顺序刷题（自动记住进度）、随机乱序（支持选项乱序）、背题模式、模拟考试（计时 + 交卷成绩单）
  - **错题本 & 收藏夹**：做错自动收录、支持按题库筛选、支持「答对自动移出错题本」与专项重刷、任意题目随时补充个人解析笔记
  - **高频效率细节**：可视化答题卡跳转、护眼夜间模式、桌面/移动端自适应、键盘快捷键（`A-E` / `1-5` 选答案，`Enter` 提交/下一题，`←` `→` 切题，`S` 收藏）

- **账号登录与跨设备记录共享**
  - **本地账号**：无需任何配置即可创建/切换多账号，隔离不同人的题库与刷题记录
  - **云端同步（Supabase Auth + RLS）**：内置零 SDK 依赖的 Supabase 认证与同步引擎，接入免费 Supabase 项目后即可在电脑和手机登录同一账号自动合并同步全部数据
  - **JSON 一键备份**：随时导出/导入完整数据包

## 快速开始

### 1. 本地直接使用（零环境依赖）
克隆或下载本仓库后，直接双击打开 `index.html` 即可在浏览器中使用，无需安装 Node.js 或启动后端服务。

仓库 `samples/` 目录下自带示例题库（`示例题库_含逐项解析.docx` 与 `.txt`），可直接拖入体验。

### 2. 开启跨设备云端账号同步（可选，免费）
1. 在 [Supabase](https://supabase.com/) 创建一个免费项目。
2. 在 Supabase 控制台的 **Authentication → Providers → Email** 中关闭 **Confirm email** 并保存（这样用户即可直接用「用户名 + 密码」免邮箱注册登录，不会触发免费版邮件频率限制）。
3. 在 Supabase 控制台的 **SQL Editor** 中执行以下 SQL（开启严格行级安全 RLS，每个用户仅可读写自己的数据）：

```sql
create table if not exists public.user_quiz_data (
  user_id uuid primary key references auth.users(id) on delete cascade,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.user_quiz_data enable row level security;

revoke all on table public.user_quiz_data from public;
revoke all on table public.user_quiz_data from anon;
grant select, insert, update, delete on table public.user_quiz_data to authenticated;

create policy "Users can view their own quiz data"
on public.user_quiz_data for select to authenticated
using ((select auth.uid()) = user_id);

create policy "Users can insert their own quiz data"
on public.user_quiz_data for insert to authenticated
with check ((select auth.uid()) = user_id);

create policy "Users can update their own quiz data"
on public.user_quiz_data for update to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

create policy "Users can delete their own quiz data"
on public.user_quiz_data for delete to authenticated
using ((select auth.uid()) = user_id);
```

3. 打开页面右上角 **「登录 / 同步」→「云端同步配置」**，填入你的 Project URL 与 Publishable/Anon Key 保存即可（或者复制 `js/cloud-config.example.js` 为 `js/cloud-config.local.js` 填入实现自动预置）。

### 3. 一键部署上线（手机随时刷）
本项目为纯静态站点，直接托管到 GitHub Pages、Netlify 或 Vercel 即可通过手机浏览器随时访问。

## 项目结构

```text
.
├── index.html                  # 主页面入口
├── css/
│   └── style.css               # 日间/夜间主题与响应式样式
├── js/
│   ├── docx-reader.js          # 纯原生 .docx 解压与 XML 文本读取器
│   ├── pdf-reader.js           # 浏览器端 PDF 坐标行重组读取器
│   ├── parser.js               # 多排版智能题库与逐项解析切分引擎
│   ├── storage.js              # 多账号本地持久化与数据合并引擎
│   ├── auth-sync.js            # 本地/云端账号认证与 Supabase 同步模块
│   ├── cloud-config.example.js # 云端配置示例模板
│   ├── sample-data.js          # 内置示例题库
│   └── app.js                  # 主界面交互控制器
└── samples/                    # 示例题库文档（.docx / .txt）
```

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
