# 状态契约（_case_state.json，schema 1）

```json
{
  "schema_version": 1,
  "matter_id": "与 matter.json 的 matter.id 完全一致",
  "case_name": "兼容镜像，权威名称在 matter.json",
  "facts":         [{"fact_id":"FACT-0001","kind":"material_record|party_statement|model_inference","text":"","source":"相对路径","locator":"页码/条款","verified":true,"supersedes":null}],
  "issues":        [{"issue_id":"ISS-0001","title":"","status":"active","fact_refs":[],"research_refs":[],"analysis_refs":[],"draft_refs":[],"prep_refs":[],"current_position":{"summary":"","confidence":"unknown"},"counterarguments":[],"evidence_gaps":[]}],
  "pending_items": [{"item_id":"TASK-0001","title":"","owner":null,"due":"YYYY-MM-DD","issue_ref":"ISS-0001","status":"open"}],
  "deadlines":     [{"deadline_id":"DL-0001","title":"","date":"YYYY-MM-DD","basis":"依据文书","verified":false,"status":"open"}],
  "artifacts":     [{"artifact_id":"RA-0001","kind":"research|analysis|draft|final|prep","title":"","path":"","sha256":"","inputs":[{"ref":"PR-0001","sha256":""}],"applicable_date":"","status":"current"}],
  "reviews":       [{"review_id":"REV-0001","kind":"self|independent","target":"","target_sha256":"","result":"upheld|weakened|refuted|insufficient_evidence|passed|failed"}],
  "sequences": {}, "last_writer": {}, "handoff_history": []
}
```

## 规则

- **身份预检**：`matter_id` 不一致 → MatterIdConflict，停止；有 matter.json 缺 state → MatterStateMissing，停止。不自动修复。
- **编号**：FACT / ISS / TASK / DL / RA / AA / DR / FN / PR / REV，四位起；`sequences` 为高水位，删除后不回收。
- **事实**：`material_record` 必须有 `source` + `locator`；旧事实不删改，修正时新增并写 `supersedes`。检索结论与分析结论**不得**登记为事实。
- **成果失效**：成果文件哈希与登记不符，或任一输入成果哈希已变化 → `stale`。失效成果不得作为新结论的依据，除非说明并重新登记。
- **复核失效**：被核文件哈希变化，旧复核自动失效。
- **未知字段保留**：手工或其他平台加的字段，脚本 round-trip 不删除。
- **期限**：`verified=false` 表示期限依据未回原件核对（例如口头告知），每次简报都会提示。
