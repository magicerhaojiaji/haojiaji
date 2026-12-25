# 好家记（核心技术模块开源）

「好家记」是一款轻量级家庭财务总账与报账协作应用。本项目不开源完整业务系统，仅面向开发者开放部分核心技术模块与设计思路，重点展示：**① 低代码看板平台**（可视化卡片拖拽缩放、网格碰撞避让与中文动态筛选配置）；**② 灵活审批流引擎**（多角色节点流转、条件路由与状态机管理）。希望能为正在搭建低代码数据看板或轻量审批系统的开发者提供实用参考。

---

## 目录结构

```text
haojiaji-core-opensource/
├── lowcode-dashboard/          # 低代码看板平台
│   ├── backend/
│   │   ├── dboard.js           # 看板数据计算、动态筛选、日期范围与分组聚合引擎
│   │   ├── filter.js           # 视图筛选条件编译器（逻辑树 → 本地可执行谓词）
│   │   └── formula.js          # 基础数值与日期口径计算工具
│   └── frontend/
│       ├── ledger.js           # 看板渲染、卡片拖拽/碰撞避让、4角缩放与低代码编辑抽屉
│       ├── ledger-core.css     # 看板网格布局、卡片交互控件与流光骨架屏样式
│       └── board-overview.css  # 「趋势与构成」总览模块布局与骨架屏样式
├── approval-workflow/          # 灵活审批流引擎
│   ├── wf_engine.js            # 核心审批工作流执行引擎（节点流转、状态机与安全防护）
│   ├── workflows.js            # 流程定义持久化与管理
│   ├── custom-approval.js      # 自定义审批表单与规则引擎
│   ├── approval-builtins.js    # 内置审批流模板与默认节点规则
│   ├── approval-definitions.js # 审批单据类型与字段定义
│   ├── approval-insights.js    # 审批流统计与洞察分析
│   ├── approval-templates.js   # 审批流程模板库
│   └── approval-formula.js     # 审批条件公式解析器
├── .gitignore
└── LICENSE
```

---

## 开源协议与开发者声明

- 本项目采用 **GNU Affero General Public License v3.0 (AGPL-3.0)** 协议开源。
- 任何使用、修改、再分发或将其部署为网络服务（SaaS）的行为，均须**保留原作者署名与版权声明**，并**依法向用户公开完整源代码**。
- **注意**：本仓库仅包含独立提取的核心技术模块源码，用于架构学习与技术参考，不包含完整业务入口与任何私有数据。
