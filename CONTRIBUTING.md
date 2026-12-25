# 如何接手一个公考题型

[平台规划与分工](docs/ROADMAP.md) · [数量关系任务书](docs/quantitative.md) · [言语理解任务书](docs/verbal.md) · [在线体验](https://sixpenny6.github.io/spatial-reasoning-helper/)

想开发一个题型，可以先试用现有助手的「新手引导」。留意用户怎样操作、怎样看到结果、怎样回到原来的练习。新科目可以按自己的特点设计互动，无需了解立体图形的求解算法。

## 第一步 · 认领一个小任务

先查 [已有议题](https://github.com/sixpenny6/spatial-reasoning-helper/issues)。如已有同类任务，在原议题下说明打算负责的部分。也可以 [新建议题](https://github.com/sixpenny6/spatial-reasoning-helper/issues/new)，把下面的内容替换成自己的方案。

```md
## 数量关系 · 行程问题

我愿意负责两车追及，主要解决考生容易混淆计时起点的问题。

### 第一次交付
甲晚出发 30 分钟。用户可以在两车的位置图上拖动时间轴，
分别查看从乙出发和从甲出发算起的时长。暂不做折返。

### 例题与预期
原创例题。甲落后 30 千米，甲、乙时速分别是 80 和 60 千米。
乙先走半小时。甲开始行驶时落后 60 千米，再过 3 小时追上。

### 分工
我负责 modules/quantitative/ 和 tests/quantitative/。
希望有人复核计算和首次使用体验。首页入口请维护者统一接入。
```

**只想帮忙出题或试用也可以。** 提供题型、容易弄错的步骤、预期答案和理由即可。引用资料请附出处和可访问链接，优先使用原创或已获授权的题目和配图。试用反馈写明操作过程、实际结果和预期结果。公开截图前遮挡个人信息。

## 第二步 · 在自己的分支开发

1. 在 GitHub 上 [Fork 原仓库](https://github.com/sixpenny6/spatial-reasoning-helper/fork)，得到自己账号下的副本。已经有副本时，先同步上游的最新改动。
2. 克隆自己的副本，确认 `origin` 对应自己的账号。下面用数量关系举例，把 `YOUR-ACCOUNT` 替换为自己的 GitHub 用户名。

```sh
git clone https://github.com/YOUR-ACCOUNT/spatial-reasoning-helper.git
cd spatial-reasoning-helper
git remote -v
git switch -c feature/quantitative-motion
```

3. 双击根目录的 `index.html` 可体验现有立体图形助手。新科目按 [科目地图](docs/ROADMAP.md) 创建自己的目录，直接打开模块内的 `index.html` 开发与试用。
4. 需要导航、公共组件或首页入口时，在议题中说明。维护者负责跨模块整合，避免多人同时改根目录。

### 建议的模块文件布局

以数量关系为例。言语理解可将 `quantitative` 换成 `verbal`。

```text
modules/quantitative/
  index.html             题型入口与操作提示
  styles.css             模块自己的样式
  examples.js            例题、出处、参考答案与解释
  logic.js               独立的计算或判题逻辑
  app.js                 页面交互和演示
  README.md              如何打开、支持哪些情况、如何验收
tests/quantitative/
  motion.test.js         正常输入、边界条件和错误输入
```

### 开发和设计约定

- 使用原生 HTML、CSS、JavaScript。沿用可双击运行的方式，资源用相对路径。例题可由普通脚本加载，避免依赖本地服务器才能读取的文件。
- 进入页面就能试一道例题。标明当前需要用户做什么，提供重做或复位。题目给出的数值明确标单位，推导过程可以逐步查看。
- 参考现有 [样式](styles.css) 的蓝色主操作、浅色背景和清晰的焦点提示。错误用红色配合文字解释，选中和正确状态不能只靠颜色区分。
- 题目数据、计算或判题逻辑、界面交互尽量分开。题目注明来源，演示题与原题清楚区分。可复用的导航和控件交给维护者统一整理。
- 需要存档时使用模块独立的存储键，例如 `exam.quantitative.v1.`。保留立体图形的 `spatial-helper.v1.` 数据。浏览器禁用存储时，仍能完成本次练习。

## 第三步 · 验收后提交合并请求

安装 Node.js 后，在仓库根目录运行测试。当前项目可以使用 Node.js 20 的内置测试工具。

```sh
node --test tests
```

提交前逐项检查。

- [ ] 能从本地直接打开模块，用相对路径加载样式、脚本和例题。
- [ ] 完整做对一道题，再故意做错一次。记录用户看到的提示和纠错过程。
- [ ] 检查边界条件、换题与重做。窄屏下可以阅读和操作，键盘焦点可见。
- [ ] 新旧测试均通过，原助手仍能打开。检查改动范围，去掉无关文件、个人存档和凭据。

下面继续以数量关系为例。暂存前先查看文件清单，按实际修改范围调整路径。

```sh
git status --short
git add -- modules/quantitative tests/quantitative
git diff --cached --stat
git diff --cached --check
git commit -m "增加行程问题的相遇与追及演示"
git push -u origin feature/quantitative-motion
```

从自己 Fork 的功能分支向 `sixpenny6/spatial-reasoning-helper` 的 `main` 发起 [Pull Request](https://github.com/sixpenny6/spatial-reasoning-helper/compare)。在 GitHub 选择跨 Fork 比较时，确认目标是原仓库，来源是自己的功能分支。可参考 [GitHub 操作说明](https://docs.github.com/zh/pull-requests/how-tos/create-pull-requests/creating-a-pull-request-from-a-fork)。

### 可复制的提交说明

```md
## 关联议题和负责范围
填写议题编号、模块目录和本次暂未支持的情况。

## 复现和验收
1. 打开哪个文件，选哪道例题。
2. 操作哪些控件，预期出现什么结果。
3. 有意改错一个条件，说明反馈及恢复步骤。

## 交付证据
附例题来源、测试结果、截图或录屏，以及需要维护者配合的入口改动。
```

## 维护者如何交接与发布

把在线助手、相应任务书和本指南发给接手人。在议题里确认由谁开发、谁复核题目、谁验收。交接给 AI 编程助手时也附上 [AGENTS.md](AGENTS.md)，明确只提交到贡献者自己的功能分支。

维护者按提交说明复现一遍，核对答案、交互、旧功能和改动范围。合并至原仓库 `main` 后，GitHub Pages 自动发布到 [原网址](https://sixpenny6.github.io/spatial-reasoning-helper/)。在 [Actions](https://github.com/sixpenny6/spatial-reasoning-helper/actions) 核对部署提交，再试用线上入口和本次改动。尚未接入首页的模块，验收时直接打开它在站点下的相对路径。
