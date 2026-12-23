# 销量规律项目协作说明

- 本项目独立运行。静态实现位于 `static/analyze_sales_patterns.py`，动态实现位于 `dynamic/serve_sales_patterns.py`。不跨项目导入订单分析或销量预测代码，不使用软链接或自动同步代码。
- 两个入口均支持无参数运行。静态模式单次生成 `output_file/鸿蒙智行销量规律分析.html` 并使用系统默认应用打开。动态模式在本机提供网页服务，每 60 秒扫描原始输入，连续稳定 60 秒后更新，浏览器在标签页可见时每 15 秒检查新版本并按需刷新，页面隐藏时暂停，恢复可见后立即检查。保留静态脚本和启动方式。不生成 Excel、JSON 或 Markdown 报告，不直接编辑生成的 HTML。
- 业务输入只读使用同级 `工作台数据/shared/订单汇总/鸿蒙智行销量数据汇总.xlsx`。`SHARED_DATA_ROOT` 可覆盖共享根；相对值基于本项目根目录，缺失时明确报错，不回退旧副本。
- 小订、留存大定、交车锁单按现有独立口径分析；小订只在小订期。缺失不补零，不以其他字段替代。
- 目录按 `static/`（单次生成）、`dynamic/`（监测服务）、`core/`（共用分析和配置）、`templates/`（共用页面）组织，不新增无必要的架构层。
- 工作区可能有用户修改，保留与当前任务无关的变更。
- 本仓库公开。只提交源码、配置、文档与合成数据测试，严禁提交原始工作簿、生成网页、业务数据、缓存、虚拟环境或凭据。
- 相关验证通过后，自动提交本次任务涉及的代码、配置、测试和文档，推送至当前分支的 GitHub 上游（当前为 `github/main`），无需再次询问。不强推、不改写历史。推送后用 `git ls-remote` 核对实际 GitHub 上游分支包含本次提交。同步受阻时保留本地提交，报告仓库、提交号和原因。
- Git 网络操作沿用目标远端当前生效的代理，先核对配置来源，不写死地址、不清空代理或绕过代理直连。

## 验证

- Python：`..\.venv\Scripts\python.exe -m unittest discover -s tests -p "test*.py"`
- 实际运行：`..\.venv\Scripts\python.exe static/analyze_sales_patterns.py`（只读共享输入，输出到本项目）。
- 动态服务改动须验证扫描/稳定时序、失败后保留上次结果、原始输入只读及静态入口兼容。
- 改动交互时运行适用的 `tests/*.cjs`；Node/Playwright 仅为开发依赖，不能成为生产运行依赖。用 `PLAYWRIGHT_MODULE` 指向已安装的 playwright 模块、`BROWSER_BINARY` 指向本机 Chrome。`test_visual_baselines.cjs` 需要先用 `tests/make_smoke_input.py` 生成合成工作簿并构建网页；`test_ui_workflow.cjs` 使用本机输入构建的网页。本机输入是测试数据，网页上的数值只用于核对功能，不作为业务结论。
