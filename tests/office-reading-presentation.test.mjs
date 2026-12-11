import assert from 'node:assert/strict';
import test from 'node:test';
import { parse } from 'node-html-parser';
import { formatOfficeReadingPresentation as format } from '../src/utils/officeReadingPresentation.js';
import { formatPsalmHtml } from '../src/utils/liturgicalHtml.js';
const text = html => parse(html.replace(/<br\s*\/?>/giu, ' ')).text.replace(/\s+/gu, ' ').trim();
for (const tag of ['p','div']) test(`${tag}: reading reference retains case and numbering; replies retain text and boundaries`, () => {
  const source = `<${tag}><b>КАРОТКАЕ ЧЫТАННЕ Рым 13, 11б. 12–13а</b></${tag}><${tag}>Слова чытання.</${tag}><${tag}>Кароткі рэспансорый</${tag}><${tag}><span style="color:red">К.</span> Адказ * першы.<br><span style="color:red">Н.</span> Адказ другі.</${tag}><${tag}>Хвала Айцу і Сыну.</${tag}>`;
  const result = format(source), root = parse(result);
  assert.equal(text(result),text(source));
  assert.equal(root.querySelector('[data-office-reference]').text,'Рым 13, 11б. 12–13а');
  assert.equal(root.querySelectorAll('[data-office-response]').length,3);
  assert.equal(root.querySelectorAll('[data-office-speaker]').length,2);
  assert.equal(format(result),result,'idempotent');
});
test('books, annotations, themes and reading prose never become structural labels', () => {
  const source='<p><b>З Паслання да Рымлянаў</b></p><p>Чытанне вучыць нас жыць.</p><p>Глава 1, 1–3</p><p>КАРОТКАЕ ЧЫТАННЕ<br>Звычайны тэкст.</p>';
  const result=parse(format(source));
  assert.equal(result.querySelectorAll('[data-liturgical-heading]').length,1);
  assert.equal(result.querySelectorAll('[data-office-reference]').length,0);
});
test('long responsory reference and empty legacy paragraphs are scoped', () => {
  const result=parse(format('<p>Рэспансорый 1 Ян 3, 1а–2</p><p>К. Першы.</p><p><br></p><p>Н. Другі.</p><p>Іншы тэкст.</p><p></p>'));
  assert.equal(result.querySelector('[data-office-reference]').text,'1 Ян 3, 1а–2');
  assert.equal(result.querySelectorAll('[data-office-response-gap]').length,1);
  assert.equal(result.querySelectorAll('[data-office-response]').length,2);
});

test('unwrapped br-only HTML keeps separate replies', () => {
  const source='Рэспансорый<br><span style="color:red">К.</span> Першы * адказ.<br><br><span style="color:red">Н.</span> Другі адказ.';
  const result=parse(format(source));
  assert.equal(result.querySelectorAll('[data-office-response]').length,2);
  assert.equal(result.querySelectorAll('[data-liturgical-heading]').length,1);
  assert.equal(text(result.toString()), text(source).replace(/\s+/gu,' ').trim());
});

test('Xavier reading keeps author metadata and groups its responsory separately', () => {
  const html = format('<p>«Ліст да св. Ігнацыя Лаёлы»<br>св. Францішка Ксавэрыя<br>'
    + '(E vita Francisci Xaverii, auctore Н. Tursellini, Romae, 1956)</p>'
    + '<p><em>Гора мне, калі я не абвяшчаю Евангелля</em></p>'
    + '<p>Мы абышлі вёскі новаахрышчаных.</p><p>Рэспансорый</p><p>Н. Амэн.</p>',
  { sectionTitle: 'Другое чытанне' });
  assert.match(html, /data-office-bibliography>[^<]+Н\. Tursellini/);
  assert.match(html, /data-office-after-reading/);
  assert.equal((html.match(/<span data-office-speaker>/g) ?? []).length, 1);
});

test('Psalm 30 relative continuation stays in one strophe', () => {
  const html = formatPsalmHtml('<p>Пане, Ты вывеў з адхлані душу маю, *<br>'
    + 'Ты ўратаваў жыццё маё сярод тых, <br><em>хто сыходзіць у магілу.</em></p>');
  assert.equal((html.match(/data-psalm-strophe/g) ?? []).length, 1);
  assert.match(html, /тых,\s+<em>хто сыходзіць у магілу/);
});

test('two italic lines identify the first reading source and left-aligned theme', () => {
  const result = parse(format(
    '<p>ПЕРШАЕ ЧЫТАННЕ<br>Кніга прарока Ісаі&nbsp;<span style="color: red">16, 1-5; 17, 4-8</span></p>'
    + '<p data-liturgical-subheading style="text-align: center"><em><span>Сіён – прытулак для маабітаў.</span></em>'
    + '<br><em><span>Навяртанне Эфраіма</span></em></p><p>Звычайны тэкст.</p>',
    { sectionTitle: 'Першае чытанне' },
  ));
  assert.equal(result.querySelector('[data-office-source]').text.trim(), 'Кніга прарока Ісаі');
  assert.equal(result.querySelector('[data-office-reference]').text, '16, 1-5; 17, 4-8');
  const theme = result.querySelector('[data-office-theme]');
  assert.equal(theme.hasAttribute('data-liturgical-subheading'), false);
  assert.equal(theme.querySelectorAll('em').length, 2);
  assert.ok(theme.querySelector('br'));
});

test('legacy compact responsory splits a pair and preserves inline text and marks', () => {
  const source = '<p>Звычайныя словы. Н. Працяг прозы.</p><p>Кароткі рэспансорый</p>'
    + '<p><span style="color: red">К.</span> Першы <em>вылучаны</em> тэкст *'
    + '<span style="color: red">Н.</span> Другі адказ.</p>';
  const result = format(source);
  const root = parse(result);
  assert.deepEqual(root.querySelectorAll('[data-office-speaker]').map(node => node.text.trim()), ['К.', 'Н.']);
  assert.deepEqual(root.querySelectorAll('[data-office-response]').map(node => node.text.trim()), [
    'К. Першы вылучаны тэкст *', 'Н. Другі адказ.',
  ]);
  assert.equal(root.querySelector('[data-office-response] em').text, 'вылучаны');
  assert.equal(format(result), result);
});
