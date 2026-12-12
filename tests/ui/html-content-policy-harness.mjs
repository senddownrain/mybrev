import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { routeLocationKey } from 'vue-router';
import { createVuetify } from 'vuetify';
import AlternativeText from '../../src/components/oraparts/AlternativeText.vue';
import DayTitle from '../../src/components/oraparts/DayTitle.vue';
import PsalmText from '../../src/components/oraparts/PsalmText.vue';
import InlineEditor from '../../src/components/admin/InlineEditor.vue';
import ParsedReadingCard from '../../src/components/readings/ParsedReadingCard.vue';
import { formatPsalmHtml } from '../../src/utils/liturgicalHtml.js';
import { getLiturgicalAlternatives } from '../../src/utils/liturgicalAlternatives.js';
import { formatOfficeReadingPresentation } from '../../src/utils/officeReadingPresentation.js';
import { expandOfficeResponsoryRepeats } from '../../src/utils/officeResponsoryRepeats.js';
import { decoratePsalmody } from '../../src/utils/psalmodyDisplay.js';
import { renderPrayerMarkdown } from '../../src/utils/prayerMarkdown.js';
import { useSettingsStore } from '../../src/stores/settings.js';
import { SYSTEM_FONT } from '../../src/constants/fonts.js';
import { checkContent } from '../../src/utils/contentPolicy/web.mjs';
import { cases } from '../fixtures/html-content-policy.mjs';
import psalm from '../fixtures/psalm-27-vespers.json';
import '../../src/styles/main.scss';
import '../../src/styles/prayer-reading.css';

const mixed = '<p onclick="">Рубрыка <span style="color: #ff0000;">†</span></p><img src="/unexpected-resource">';
const psalmHtml = formatPsalmHtml(psalm.vesperPs1);
const officeHtml = '<p>Першае чытанне</p><p><span style="color: #ff0000;">Другі радок</span><br>Тэкст.</p><p>Рэспансорый</p><p>К. Радок.</p><p>Н. Адказ.</p>';
const prayer = cases.find(item => item.name === 'prayer with semantic markup');
const prayerResult = checkContent({ type: 'markdown', path: 'text', value: prayer.value }, { profile: 'prayer', stage: 'render' });
const app = createApp({
  render: () => h('main', [
    h('section', { id: 'day' }, h(DayTitle, { dayData: { _title: 'Дзень', comment: mixed } })),
    h('section', { id: 'office' }, h(AlternativeText, {
      text: '<div data-alternative-title="Або"><p>К. Радок.</p><p>Н. Адказ.</p></div>' + mixed,
      kind: 'responsory',
    })),
    h('section', { id: 'psalm' }, h(PsalmText, { html: psalmHtml })),
    h('section', { id: 'preview' }, h(InlineEditor, { modelValue: mixed, fieldTitle: 'Поле' })),
    h('section', { id: 'reading' }, h(ParsedReadingCard, { reading: { _sections: [
      { kind: 'reading', text: mixed, alternatives: [{ text: '<p>Іншы варыянт</p>' }] },
      { kind: 'psalm', verses: ['Першы * Другі †', { text: '<p>Трэці</p>' }] },
    ] } })),
    h('section', { id: 'office-comparison', class: 'liturgical-hour-column' },
      h(AlternativeText, { text: officeHtml, kind: 'office-reading', sectionTitle: 'Першае чытанне' })),
    h('section', { id: 'prayer-comparison', class: 'prayer-document prayer-text', innerHTML: prayerResult.checkedHtml }),
  ]),
});
const pinia = createPinia();
app.use(pinia);
app.use(createVuetify());
localStorage.setItem('fontFamily', SYSTEM_FONT);
app.provide(routeLocationKey, { params: {}, query: {} });
for (const name of ['v-col', 'v-card', 'v-toolbar', 'v-toolbar-title', 'v-spacer', 'v-chip', 'v-btn',
  'v-divider', 'v-card-text', 'v-card-actions', 'v-icon']) {
  app.component(name, { render() { return h(name === 'v-btn' ? 'button' : 'div', this.$slots.default?.()); } });
}
app.mount('#app');
window.contentPolicySmoke = {
  results: cases.map(fixture => checkContent(
    { type: fixture.type ?? 'html', value: fixture.value, path: 'textVersions.be' },
    { profile: fixture.profile, anchorScope: 'c21-test', stage: 'render' },
  )),
  async psalmody(mode) {
    useSettingsStore(pinia).psalmodyMode = mode;
    await nextTick();
  },
  async appearance(theme, scale) {
    const settings = useSettingsStore(pinia);
    settings.themePreference = theme;
    settings.fontSizeMultiplier = scale;
    await nextTick();
  },
  baseline(fixture) {
    if (fixture === 'psalm') {
      const wrapper = document.createElement('div');
      wrapper.innerHTML = psalmHtml;
      return decoratePsalmody(wrapper, { mode: useSettingsStore(pinia).psalmodyMode }).innerHTML;
    }
    if (fixture === 'office') {
      const [option] = getLiturgicalAlternatives(officeHtml, 'office-reading');
      return expandOfficeResponsoryRepeats(formatOfficeReadingPresentation(option.html, { sectionTitle: 'Першае чытанне' }));
    }
    return renderPrayerMarkdown(prayer.value, 'mybrev-markdown');
  },
};
