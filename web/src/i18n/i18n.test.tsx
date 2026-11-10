import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { dictionaries, getLocale, LanguageSelector, setLocale, storageKey, t, ui, useLocale } from './index';
import { ProductImage } from '../features/projects/ProductImages';
import { money } from '../features/market/PriceHistogram';

afterEach(() => { cleanup(); setLocale('zh-CN'); localStorage.clear(); });
describe('shared interface language', () => {
  it('keeps listing currency and values in CNY in both languages', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      setLocale(locale);
      expect(money(6000)).toBe('¥6,000');
      expect(money(123.45)).toBe('¥123.45');
      expect(t('挂牌价格区间（元）')).not.toMatch(/dollar|USD|\$/i);
      expect(t('预算上限（元）')).not.toMatch(/dollar|USD|\$/i);
    }
    expect(t('当前项目报告将此商品列为 AI 候选。候选身份不等于已完成实物或卖家核验。')).toContain('item or seller has been independently verified');
  });
  it('covers explicit source-copy keys used by frontend components', () => {
    const sources = import.meta.glob('../**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    for (const [file, source] of Object.entries(sources)) {
      if (/\.(test|spec)\./.test(file)) continue;
      for (const match of source.matchAll(/\b(?:t|sourceText)\(\s*("(?:\\.|[^"\\])*")/g)) {
        const key = JSON.parse(match[1]) as string;
        expect(Object.hasOwn(dictionaries.en, key), `${file}: ${key}`).toBe(true);
      }
    }
  });
  it('does not translate a real product title even when it equals a UI key', () => {
    setLocale('en');
    render(<ProductImage title="研究概览" src="/synthetic-listing.png" />);
    expect(screen.getByRole('img', { name: '研究概览' })).toHaveAttribute('alt', '研究概览');
  });
  it('starts in Simplified Chinese and uses a single persistent preference', () => {
    expect(getLocale()).toBe('zh-CN');
    render(<LanguageSelector />);
    expect(screen.queryByText('文 / EN')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveAccessibleName('界面语言');
    expect(document.querySelector('.sp-language svg')).toHaveAttribute('aria-hidden', 'true');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'en' } });
    expect(t('研究概览')).toBe('Research Overview');
    expect(localStorage.getItem(storageKey)).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'zh-CN' } });
    expect(t('研究概览')).toBe('研究概览');
  });
  it('keeps form input, selection, raw listing text and report content intact', () => {
    function Page() {
      useLocale();
      const [input, setInput] = useState(''), [selected, setSelected] = useState(false);
      return <><LanguageSelector /><h1>{t('全部商品')}</h1><input aria-label="draft" value={input} onChange={event => setInput(event.target.value)} />
        <input type="checkbox" aria-label="selection" checked={selected} onChange={event => setSelected(event.target.checked)} />
        <article data-testid="listing">研究概览</article><article data-testid="report">候选清单</article></>;
    }
    render(<Page />);
    fireEvent.change(screen.getByLabelText('draft'), { target: { value: '成色好的手柄' } });
    fireEvent.click(screen.getByLabelText('selection'));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'en' } });
    expect(screen.getByRole('heading')).toHaveTextContent('All Listings');
    expect(screen.getByLabelText('draft')).toHaveValue('成色好的手柄');
    expect(screen.getByLabelText('selection')).toBeChecked();
    expect(screen.getByTestId('listing')).toHaveTextContent('研究概览');
    expect(screen.getByTestId('report')).toHaveTextContent('候选清单');
  });
  it('late-binds presentation maps without translating enum values', () => {
    const labels = ui([['running', '运行中']] as const);
    setLocale('en'); expect(labels[0]).toEqual(['running', 'Running']);
    setLocale('zh-CN'); expect(labels[0]).toEqual(['running', '运行中']);
  });
  it('translates formatted UI feedback without translating interpolated user content', () => {
    setLocale('en');
    expect(t('研究概览')).toBe('Research Overview');
    expect(t('查看商品 #{0} 详情', [12])).toContain('12');
    const formatted = 'Synthetic offline diagnostic。可重试或继续手动填写。';
    expect(t(formatted)).not.toMatch(/[\u3400-\u9fff]/);
    expect(t('选择 {0}', ['研究概览'])).toContain('研究概览');
  });
  it('has corresponding nonempty dictionaries and identical interpolation slots', () => {
    expect(Object.keys(dictionaries.en).sort()).toEqual(Object.keys(dictionaries['zh-CN']).sort());
    for (const [key, value] of Object.entries(dictionaries.en)) {
      expect(value.trim(), key).not.toBe('');
      expect(value, key).not.toMatch(/[\u3400-\u9fff]/);
      expect([...value.matchAll(/\{\d+\}/g)].map(m => m[0]).sort(), key)
        .toEqual([...key.matchAll(/\{\d+\}/g)].map(m => m[0]).sort());
    }
  });
});
