import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement, type ComponentType, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import postcss from 'postcss';
import ts from 'typescript';
import { qalaBrandMark, qalaFaviconSvg, qalaFaviconUrl } from '../lib/qala-brand.ts';
import { userManagementHref, workingSystemHref } from '../lib/interface-navigation.ts';

const read = (relative: string) => fs.readFileSync(new URL(relative, import.meta.url), 'utf8');
const requireFromTests = createRequire(import.meta.url);

function renderComponent(path: string, modules: Record<string, unknown> = {}) {
  const {outputText} = ts.transpileModule(read(path), {
    fileName: path,
    compilerOptions: {jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022},
  });
  const compiled: Record<string, unknown> = {};
  new Function('require', 'exports', outputText)((name: string) => {
    if (Object.hasOwn(modules, name)) return modules[name];
    return name.endsWith('.css') ? {} : requireFromTests(name);
  }, compiled);
  return compiled;
}

test('entry and compact brand use the same uncropped SVG as both favicon sources', () => {
  assert.equal(read('../public/favicon.svg').trim(), qalaFaviconSvg);
  assert.equal(decodeURIComponent(qalaFaviconUrl.split(',')[1]), qalaFaviconSvg);
  const layout = renderComponent('../app/layout.tsx', {'@/lib/qala-brand':{qalaFaviconUrl}});
  assert.deepEqual((layout.metadata as {icons:unknown}).icons, {icon:{url:qalaFaviconUrl,type:'image/svg+xml',sizes:'any'}});
  const app = read('../components/CityApp.tsx');
  assert.match(app, /<h1><QalaBrand\s*\/>/u);
  assert.match(app, /<QalaBrand markOnly className="workspace-mobile-brand"\s*\/>/u);
  assert.match(read('../components/StandaloneAuth.tsx'), /<a href=\{href\} className="sa-brand">\s*<QalaBrand\s*\/>/u);
  assert.doesNotMatch(app, /QALA_Atlas_approved_logo\.png/u);
  const Brand = renderComponent('../components/QalaBrand.tsx', {'@/lib/qala-brand':{qalaBrandMark}}).default as ComponentType<{markOnly?: boolean}>;
  for(const markOnly of [true,false]) {
    const html = renderToStaticMarkup(createElement(Brand,{markOnly}));
    assert.match(html, /viewBox="0 0 64 64" width="34" height="34" aria-hidden="true" focusable="false"/u);
    assert.doesNotMatch(html, /<img|<image|href=/u);
    assert.ok(html.includes(qalaBrandMark.outline+' '+qalaBrandMark.towers) && html.includes(qalaBrandMark.tail));
    assert.equal(html.includes('<strong>QALA</strong> <span>Atlas</span>'), !markOnly);
  }
});

test('the refreshed console and workspace keep the ordinary round-trip links', () => {
  assert.equal(workingSystemHref,'/');
  assert.equal(userManagementHref,'/admin/accounts');
  assert.match(read('../components/StandaloneAuth.tsx'),/<a href=\{workingSystemHref\}[^>]*>Открыть рабочую систему/u);
  assert.match(read('../components/CityApp.tsx'),/showUserManagement && <a href=\{userManagementHref\}[^>]*>[^\n]*Управление пользователями/u);
});

test('shared control and navigation colors remain distinguishable on their surfaces', () => {
  const colors = new Map<string,string>();
  postcss.parse(read('../app/interface-tokens.css')).walkDecls(declaration => {colors.set(declaration.prop, declaration.value);});
  const luminance = (token: string) => {
    const hex = colors.get(token)!;
    assert.match(hex, /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/u);
    const full = hex.length === 4 ? hex.slice(1).replace(/./g, char => char+char) : hex.slice(1);
    const channels = full.match(/.{2}/g)!.map(item=>parseInt(item,16)/255)
      .map(item=>item <= .04045 ? item/12.92 : ((item+.055)/1.055)**2.4);
    return .2126*channels[0]+.7152*channels[1]+.0722*channels[2];
  };
  const contrast = (first: string, second: string) => {
    const [low,high]=[luminance(first),luminance(second)].sort((a,b)=>a-b);
    return (high+.05)/(low+.05);
  };
  for(const [foreground,background] of [['--ink','--surface-subtle'],['--muted','--canvas'],['--teal-hover','--teal-light'],['--white','--teal']]) {
    assert.ok(contrast(foreground,background)>=4.5,foreground+' on '+background);
  }
  for(const surface of ['--surface','--surface-subtle','--teal-light']) assert.ok(contrast('--focus',surface)>=3,surface);
  for(const surface of ['--surface','--surface-subtle']) assert.ok(contrast('--control-border',surface)>=3,surface);
});

test('allocation defers sorting and row elements until opened, while direct and print views render complete rows', () => {
  type Props = {mode:'odn'; rows: {id:string;number:number;area:number;allocated:number}[]; totalArea:number; printing?:boolean; expanded?:boolean};
  type Table = (props: Props) => ReactElement<{onToggle:(event:{currentTarget:{open:boolean}})=>void}>;
  let mounted = false;
  const Table = renderComponent('../components/AccountingAllocationTable.tsx', {
    react: {useState: (initial:unknown) => typeof initial==='string'?[initial,()=>{}]:[mounted,(value:boolean)=>{mounted=value;}]},
  }).AccountingAllocationTable as Table;
  let readNumbers = 0;
  const props: Props = {mode:'odn',totalArea:90,rows:[
    {id:'test-two',get number() {readNumbers++;return 2;},area:50,allocated:60},
    {id:'test-one',get number() {readNumbers++;return 1;},area:40,allocated:50},
  ]};
  const initial = Table(props);
  const closed = renderToStaticMarkup(initial);
  assert.match(closed,/Доли ОДН по жилым помещениям \(2\)/u);
  assert.doesNotMatch(closed,/<table|<tbody/u);
  assert.equal(readNumbers,0);
  initial.props.onToggle({currentTarget:{open:false}});
  assert.equal(mounted,false);
  initial.props.onToggle({currentTarget:{open:true}});
  const opened = renderToStaticMarkup(Table(props));
  assert.match(opened,/<table class="accounting-allocation-table"/u);
  assert.ok(readNumbers > 0 && opened.indexOf('Помещение № 1') < opened.indexOf('Помещение № 2'));
  assert.match(opened, /tabindex="0" role="region"/u);
  mounted = false;
  assert.match(renderToStaticMarkup(Table({...props,expanded:true})),/<details[^>]*open=""[^>]*>.*<tbody>/u);
  const print = renderToStaticMarkup(Table({...props,printing:true}));
  assert.match(print,/<details[^>]*open=""[^>]*>.*<tbody>/u);
  assert.doesNotMatch(print,/tabindex=/u);
});

test('table width contributes no intrinsic minimum to the passport while its own keyboard region scrolls', () => {
  const css = postcss.parse(read('../components/accounting-allocation-table.css'));
  const rules = new Map<string,Record<string,string>>();
  css.walkRules(rule=>{
    const scope = rule.parent?.type === 'atrule' ? rule.parent.params : 'base';
    const declarations: Record<string,string> = {};
    rule.walkDecls(decl=>{declarations[decl.prop]=decl.value;});
    rules.set(`${scope}:${rule.selector}`,declarations);
  });
  assert.equal(rules.get('base:.accounting-record-summary')?.['grid-template-columns'],'minmax(0, 1fr)');
  const screen=rules.get('screen:.accounting-allocation-scroll')!;
  assert.equal(screen.contain,'inline-size');
  assert.equal(screen['max-inline-size'],'100%');
  assert.equal(screen['min-inline-size'],'0');
  assert.equal(screen['overflow-x'],'auto');
  assert.equal(rules.get('print:.accounting-allocation-scroll')?.overflow,'visible');
  assert.ok(!rules.get('print:.accounting-allocation-scroll')?.contain);
  assert.equal(rules.get('screen:.accounting-allocation-table[data-allocation-mode="odn"]')?.['min-inline-size'],'29rem');
  assert.equal(rules.get('screen:.accounting-allocation-table[data-allocation-mode="contribution"]')?.['min-inline-size'],'40rem');
});
