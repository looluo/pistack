# Vendor patches

`vendor/pstack/` 是上游 `cursor/plugins` 的 `pstack/` 目录在 **Ref** `ecaecf2a4bcdf75d2e0ebfcd3a20dcdbcb2320a8`（版本 `0.15.51`）的逐字节拷贝，除下面列出的之外没有任何改动。

- 上游 `pstack` tree：`defc4895e1ba72b7192d051a9560ee9d0c6ad363`
- 拷进来的文件：627 个（上游 643 个）
- 不拷：`automations/`（Cursor-only，12 文件）、`assets/`、`plugin.json`、`.cursor-plugin/`、`.gitignore`
- `.gitattributes` 对 `vendor/pstack/**` 设 `-text`：两个方向都不做换行转换，blob 就是上游的 blob

## 唯一补丁：`skills/poteto-mode/scripts/worktree-audit.sh`

脚本按「最近一次在这个 worktree 里聊过的会话」给 worktree 记日期。上游读 Cursor 的 transcript 目录；这里读 Pi 的 sessions 目录。

第 72–74 行（三行）→五行，第 115–116 行（两行）→两行：

```bash
# 上游
# Transcripts dir: ~/.cursor/projects/<slugified-repo-path>/agent-transcripts.
slug=$(printf '%s' "$main_wt" | sed 's#^/##; s#/#-#g')
transcripts="$HOME/.cursor/projects/$slug/agent-transcripts"

# 补丁后
# Sessions dir (pi-agent-electron): ${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/sessions/--<slug>--/,
# where <slug> is the repo path with its leading separator dropped and "/", "\" and ":" changed to "-".
agent_dir="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
slug=$(printf '%s' "$main_wt" | sed 's#^/##; s#^\\##; s#/#-#g; s#\\#-#g; s#:#-#g')
transcripts="$agent_dir/sessions/--$slug--"
```

agent dir 取 `PI_CODING_AGENT_DIR`（`--agent-dir` 会设；脚本不展开 `~`，请给绝对路径），否则 `~/.pi/agent`；slug 去一个首分隔符，`/`、`\`、`:` → `-`，两侧包 `--`（`C:\x\y` → `--C--x-y--`）。

第 115–116 行（两行）→两行：`rg -l` → `rg -0 -l`，`xargs stat` → `xargs -0 stat`。Windows 上 rg 输出 `…\file.jsonl`，`xargs` 会把反斜杠当转义吃掉，`stat` 找不到文件，`LAST_CHAT` 永远是 `-`。

脚本只搜这一个目录；在 linked worktree 里开的会话，其 session 文件在 worktree 自己的 slug 目录下，搜不到——与上游行为一致。

## Bump 三步

在一个 `cursor/plugins` 克隆里取新 Ref（`git rev-parse <sha>:pstack` 记下 tree，`plugin.json` 记下版本），然后：

1. **重新拷贝**：

   ```bash
   rm -rf vendor/pstack && mkdir -p vendor/pstack
   git -C <cursor-plugins 克隆> archive --format=tar <sha>:pstack | tar -x -C vendor/pstack
   rm -rf vendor/pstack/{automations,assets,plugin.json,.cursor-plugin,.gitignore}
   ```

   更新 `package.json` 的 `version`（`<上游版本>-pi.<N>`）、本文档顶部的 Ref 与 tree、README 里的版本与 Ref。

2. **重新套用补丁**：按上面两段 before/after 改 `worktree-audit.sh`（先 diff 上游该文件，确认那几行没漂移；漂移了就先想清楚新形状）。检查 `agents/poteto-agent.md`、`agents/comment-sicko.md` 相对上游 `agents/*.md` 的转换规则是否还成立（`poteto-agent.md` 正文里的 Cursor 兜底链那一句）。

3. **核对**：

   ```bash
   # 逐文件 blob 哈希：除 worktree-audit.sh 外必须全部相同
   git -C <cursor-plugins 克隆> ls-tree -r <sha> pstack | awk '{print $3, $4}' \
     | grep -v -E ' pstack/(automations/|assets/|plugin\.json|\.cursor-plugin/|\.gitignore$)' \
     | while read -r blob path; do rel=${path#pstack/}; [ "$(git hash-object --no-filters "vendor/pstack/$rel")" = "$blob" ] || echo "DIFF $rel"; done
   # 多出来的文件
   comm -13 <(git -C <cursor-plugins 克隆> ls-tree -r --name-only <sha> pstack | sed 's#^pstack/##' | sort) <(cd vendor/pstack && find . -type f | sed 's#^\./##' | sort)
   ```

   期望只有一行 `DIFF skills/poteto-mode/scripts/worktree-audit.sh`，没有多余文件。

**Windows 上执行位**：`core.filemode=false` 时 `git add` 按 lstat 记模式，带 shebang 的脚本会记成 100644。`git add` 之后对上游 755 的文件补一次：

```bash
git update-index --chmod=+x vendor/pstack/skills/poteto-mode/scripts/watch-pr/watch-pr \
  vendor/pstack/skills/poteto-mode/scripts/worktree-audit.sh \
  vendor/pstack/skills/show-me-your-work/scripts/log.sh \
  vendor/pstack/skills/statechart/scripts/statechart \
  vendor/pstack/skills/statechart/scripts/test/java.ts
# 对账
git ls-files -s vendor/pstack | grep ^100755 | awk '{print $4}'
git -C <cursor-plugins 克隆> ls-tree -r <sha> pstack | awk '$1=="100755"{print $4}'
```

两列输出（去掉 `pstack/` 前缀）应一致。

## 死链

`README.md:287,289` 与 `docs/guide/07-overnight.md:118` 链到 `automations/benny/`，未拷，故为死链。Adapter 把 Cursor Automations 列为 skip，不修。
