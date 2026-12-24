/**
 * 富文本编辑器 / 评分理由编辑器共用的 LaTeX 片段。
 * 移植自原项目 src/renderer/common/formula-snippets.ts。
 */

/** 公式弹窗里的快捷片段：点击即填入 LaTeX 源码（12 个） */
export interface QuickTex {
  label: string
  tex: string
}

export const QUICK_TEX: QuickTex[] = [
  { label: '分式', tex: String.raw`\frac{a}{b}` },
  { label: '根式', tex: String.raw`\sqrt{x}` },
  { label: '上标', tex: String.raw`x^{2}` },
  { label: '下标', tex: String.raw`x_1` },
  { label: '求和', tex: String.raw`\sum_{i=1}^{n} i` },
  { label: '积分', tex: String.raw`\int_0^1 x\,dx` },
  { label: '极限', tex: String.raw`\lim_{x \to 0} f(x)` },
  { label: '导数', tex: String.raw`f'(x)=\frac{df}{dx}` },
  { label: '希腊字母', tex: String.raw`\alpha,\ \beta,\ \theta,\ \pi` },
  { label: '不等号', tex: String.raw`\geq,\ \leq,\ \neq,\ \approx` },
  { label: '分段函数', tex: String.raw`\begin{cases} x^2, & x \geq 0 \\ -x, & x < 0 \end{cases}` },
  { label: '求根公式', tex: String.raw`\frac{-b \pm \sqrt{b^2-4ac}}{2a}` }
]

/** 工具栏「常用」一键插入片段（已带 $ / $$ 包裹） */
export const READY_SNIPPETS: QuickTex[] = [
  { label: '行内公式', tex: String.raw`$x^2 + y^2 = r^2$` },
  { label: '独立公式', tex: `\n$$\n${String.raw`f(x) = ax^2 + bx + c`}\n$$\n` },
  { label: '分式', tex: String.raw`$\frac{a}{b}$` },
  { label: '根式', tex: String.raw`$\sqrt{b^2-4ac}$` },
  { label: '求和', tex: String.raw`$\sum_{i=1}^{n} i = \frac{n(n+1)}{2}$` },
  { label: '积分', tex: String.raw`$\int_a^b f(x)\,dx$` },
  { label: '分段函数', tex: `\n$$\nf(x) = ${String.raw`\begin{cases} x^2, & x \geq 0 \\ -x, & x < 0 \end{cases}`}\n$$\n` },
  { label: '表格', tex: '\n| 小题 | 得分 | 说明 |\n| --- | --- | --- |\n| （1） |  |  |\n' }
]
