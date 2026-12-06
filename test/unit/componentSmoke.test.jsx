// 组件层最薄的 smoke：SSR 渲染不依赖 jsdom，能抓到「默认态渲染错分支」这类缺陷。
import { describe, it, expect } from 'vitest'
import { renderToString } from 'react-dom/server'
import AiTutor from '../../src/components/AiTutor'

describe('AiTutor 渲染 smoke', () => {
  it('默认显示答疑说明与模式标签', () => {
    const html = renderToString(<AiTutor />)
    expect(html).toContain('AI 名师')
    expect(html).toContain('答疑')
    expect(html).toContain('问一道题、一个知识点')
  })
})
