<template>
  <div @paste.capture="paste" @beforeinput.capture="replaceSelection" @drop.capture.prevent.stop>
    <QuillEditor
      :content="editorContent"
      content-type="html"
      theme="snow"
      :toolbar="toolbar"
      :options="options"
      @ready="onReady"
      @textChange="updateContent"
    />
    <p v-if="invalid" class="text-error text-body-2" role="status">
      У тэксце ёсць непадтрыманае фарматаванне. Праверце тэкст перад захаваннем.
    </p>
  </div>
</template>

<script setup>
import { ref, watch } from 'vue';
import { QuillEditor } from '@vueup/vue-quill';
import '@vueup/vue-quill/dist/vue-quill.snow.css';
import { checkContent } from '@/utils/contentPolicy/web.mjs';

const props = defineProps({
  content: { type: String, default: '' },
  profile: { type: String, default: 'liturgical' },
});
const emit = defineEmits(['update:content']);
const toolbar = [
  [{ header: [1, 2, 3, 4, 5, 6, false] }],
  ['bold', 'italic', 'underline'],
  [{ list: 'ordered' }, { list: 'bullet' }, { align: [false, 'center', 'justify'] }],
  ['blockquote', 'link'],
  [{ color: ['#ff0000', false] }, 'clean'],
];
const options = { formats: ['bold', 'italic', 'underline', 'list', 'link', 'color', 'align', 'header', 'blockquote'] };
const editorContent = ref('');
const invalid = ref(false);
let quill;
let emittedValue;

function onReady(editor) {
  quill = editor;
}

const check = (value, stage) => checkContent(
  { type: 'html', value: value ?? '', path: 'text' }, { profile: props.profile, stage },
);
watch(() => [props.content, props.profile], ([value, profile], [, previousProfile] = []) => {
  if (value === emittedValue && profile === previousProfile) return;
  const result = check(value, 'render');
  invalid.value = !result.ok;
  editorContent.value = result.checkedHtml ?? '';
}, { immediate: true });

function updateContent({ source, oldContents }) {
  if (!quill || source !== 'user') return;
  const fragment = quill.root.cloneNode(true);
  for (const link of fragment.querySelectorAll('a[target="_blank"][rel="noopener noreferrer"]')) {
    link.removeAttribute('target');
    link.removeAttribute('rel');
  }
  for (const span of fragment.querySelectorAll('span[style="color: rgb(255, 0, 0);"]')) {
    span.setAttribute('style', 'color: #ff0000;');
  }
  for (const paragraph of fragment.querySelectorAll('p[class="ql-align-center"], p[class="ql-align-justify"]')) {
    if (paragraph.hasAttribute('style')) continue;
    paragraph.setAttribute('style', `text-align: ${paragraph.className.slice('ql-align-'.length)};`);
    paragraph.removeAttribute('class');
  }
  const value = fragment.innerHTML;
  const result = check(value, 'write');
  invalid.value = !result.ok;
  if (!result.ok) {
    quill.setContents(oldContents, 'silent');
    return;
  }
  emittedValue = value;
  emit('update:content', value);
}

// Typing over several selected paragraphs: the browser's own replacement loses the first
// character in Quill, so the replacement is made through the editor.
function replaceSelection(event) {
  if (event.inputType !== 'insertText' || event.isComposing || !event.data) return;
  const selection = quill?.getSelection();
  if (!selection?.length) return;
  event.preventDefault();
  const { bold, italic, underline, color, link } = quill.getFormat(selection);
  const formats = Object.fromEntries(Object.entries({ bold, italic, underline, color, link }).filter(([, value]) => value));
  const Delta = quill.getContents().constructor;
  quill.updateContents(new Delta().retain(selection.index).delete(selection.length).insert(event.data, formats), 'user');
  quill.setSelection(selection.index + event.data.length, 0, 'silent');
}

function paste(event) {
  event.preventDefault();
  event.stopImmediatePropagation();
  const selection = quill?.getSelection(true);
  if (!selection || !event.clipboardData) return;
  const html = event.clipboardData.getData('text/html');
  const text = event.clipboardData.getData('text/plain');
  const approved = html && check(html, 'render').checkedHtml;
  const Delta = quill.getContents().constructor;
  const insertion = approved ? quill.clipboard.convert(approved) : new Delta().insert(text);
  if (!insertion.length()) return;
  quill.updateContents(new Delta().retain(selection.index).delete(selection.length).concat(insertion), 'user');
  quill.setSelection(selection.index + insertion.length(), 0, 'silent');
}
</script>
