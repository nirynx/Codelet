import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';

const darkHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: '#c792ea' },
  { tag: [tags.name, tags.deleted, tags.character, tags.macroName], color: '#e4e4e7' },
  { tag: [tags.function(tags.variableName), tags.labelName], color: '#82aaff' },
  { tag: [tags.color, tags.constant(tags.name), tags.standard(tags.name)], color: '#f78c6c' },
  { tag: [tags.definition(tags.name), tags.separator], color: '#e4e4e7' },
  {
    tag: [
      tags.typeName,
      tags.className,
      tags.number,
      tags.changed,
      tags.annotation,
      tags.modifier,
      tags.self,
      tags.namespace,
    ],
    color: '#ffcb6b',
  },
  { tag: [tags.operator, tags.operatorKeyword, tags.url, tags.escape, tags.regexp], color: '#89ddff' },
  { tag: [tags.meta, tags.comment], color: '#6b7280', fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, color: '#82aaff', textDecoration: 'underline' },
  { tag: tags.heading, fontWeight: 'bold', color: '#82aaff' },
  { tag: [tags.atom, tags.bool, tags.special(tags.variableName)], color: '#f78c6c' },
  { tag: [tags.processingInstruction, tags.string, tags.inserted], color: '#c3e88d' },
  { tag: tags.invalid, color: '#f87171' },
]);

const lightHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: '#7c3aed' },
  { tag: [tags.name, tags.deleted, tags.character, tags.macroName], color: '#18181b' },
  { tag: [tags.function(tags.variableName), tags.labelName], color: '#2563eb' },
  { tag: [tags.color, tags.constant(tags.name), tags.standard(tags.name)], color: '#c2410c' },
  { tag: [tags.definition(tags.name), tags.separator], color: '#18181b' },
  {
    tag: [
      tags.typeName,
      tags.className,
      tags.number,
      tags.changed,
      tags.annotation,
      tags.modifier,
      tags.self,
      tags.namespace,
    ],
    color: '#b45309',
  },
  { tag: [tags.operator, tags.operatorKeyword, tags.url, tags.escape, tags.regexp], color: '#0369a1' },
  { tag: [tags.meta, tags.comment], color: '#71717a', fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, color: '#2563eb', textDecoration: 'underline' },
  { tag: tags.heading, fontWeight: 'bold', color: '#2563eb' },
  { tag: [tags.atom, tags.bool, tags.special(tags.variableName)], color: '#c2410c' },
  { tag: [tags.processingInstruction, tags.string, tags.inserted], color: '#15803d' },
  { tag: tags.invalid, color: '#dc2626' },
]);

export function createDarkEditorTheme(fontSize: number): Extension {
  return [
    EditorView.theme(
      {
        '&': {
          color: '#e4e4e7',
          backgroundColor: '#141416',
          height: '100%',
          fontSize: `${fontSize}px`,
        },
        '.cm-content': {
          caretColor: '#e4e4e7',
          fontFamily: 'var(--font-mono)',
          padding: '8px 0',
        },
        '.cm-cursor, .cm-dropCursor': {
          borderLeftColor: '#e4e4e7',
        },
        '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
          backgroundColor: '#273549',
        },
        '.cm-gutters': {
          backgroundColor: '#141416',
          color: '#52525b',
          borderRight: '1px solid #242428',
          fontFamily: 'var(--font-mono)',
          minWidth: '42px',
        },
        '.cm-activeLineGutter': {
          backgroundColor: '#1c1c20',
          color: '#a1a1aa',
        },
        '.cm-activeLine': {
          backgroundColor: 'rgba(255, 255, 255, 0.03)',
        },
        '.cm-matchingBracket': {
          backgroundColor: 'rgba(255, 255, 255, 0.1)',
          outline: '1px solid #52525b',
        },
        '.cm-panels': {
          backgroundColor: '#1b1b1e',
          color: '#e4e4e7',
          borderTop: '1px solid #2a2a2f',
          borderBottom: '1px solid #2a2a2f',
        },
        '.cm-textfield': {
          backgroundColor: '#141416',
          color: '#e4e4e7',
          border: '1px solid #323238',
        },
        '.cm-button': {
          backgroundImage: 'none',
          backgroundColor: '#27272c',
          color: '#e4e4e7',
          border: '1px solid #3a3a42',
        },
      },
      { dark: true }
    ),
    syntaxHighlighting(darkHighlight),
  ];
}

export function createLightEditorTheme(fontSize: number): Extension {
  return [
    EditorView.theme(
      {
        '&': {
          color: '#18181b',
          backgroundColor: '#ffffff',
          height: '100%',
          fontSize: `${fontSize}px`,
        },
        '.cm-content': {
          caretColor: '#18181b',
          fontFamily: 'var(--font-mono)',
          padding: '8px 0',
        },
        '.cm-cursor, .cm-dropCursor': {
          borderLeftColor: '#18181b',
        },
        '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
          backgroundColor: '#dbeafe',
        },
        '.cm-gutters': {
          backgroundColor: '#fafafa',
          color: '#a1a1aa',
          borderRight: '1px solid #e4e4e7',
          fontFamily: 'var(--font-mono)',
          minWidth: '42px',
        },
        '.cm-activeLineGutter': {
          backgroundColor: '#f4f4f5',
          color: '#52525b',
        },
        '.cm-activeLine': {
          backgroundColor: 'rgba(0, 0, 0, 0.025)',
        },
        '.cm-matchingBracket': {
          backgroundColor: 'rgba(0, 0, 0, 0.06)',
          outline: '1px solid #a1a1aa',
        },
        '.cm-panels': {
          backgroundColor: '#f4f4f5',
          color: '#18181b',
          borderTop: '1px solid #e4e4e7',
          borderBottom: '1px solid #e4e4e7',
        },
      },
      { dark: false }
    ),
    syntaxHighlighting(lightHighlight),
  ];
}
