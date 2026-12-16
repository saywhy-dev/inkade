# Spec Delta — ui-primitive-architecture-guards

## Purpose

将组件原语收敛与交互通道约束固化为 `scripts/eslint-plugins/architecture/` 静态门禁规则，确保后续迭代无法静默引入绕行旁路或回潮。

## ADDED Requirements

### Requirement: 3C-6 架构级 ESLint 原语与交互守卫
静态检查 `bun run lint` SHALL 通过 `inkade-arch/*` 规则强制拦截以下绕行行为（支持受控白名单与正反例单测覆盖）：
1. 业务与编辑器源码禁止绕过共享 notifier 直接调用 `toastManager.add`；
2. 业务源码禁止新增未通过 `@inkade/ui` 原语包装的纯图标关闭/工具栏 `<button>` 与手写 `border-dashed` 伪空态容器；
3. 业务源码禁止新增局部手写 `keydown` 浮层检测逻辑（必须消费统一快捷键/浮层守卫）。

#### Scenario: 开发者在业务组件中新增裸 toastManager.add 或手写虚线空态
- **WHEN** 业务文件绕过共享原语写入 `toastManager.add(...)` 或手写虚线空态/裸图标关闭按钮并运行 `bun run lint`
- **THEN** 架构 ESLint 规则直接报错并给出应使用的标准原语指引，且白名单内的 `@inkade/ui` 原语实现自身不受误伤
