import { firestoreErrorCode, firestoreErrorMessage } from './firestoreErrors.mjs';

const reasons = {
  'app-check-required': 'Не ўдалося пацвердзіць сапраўднасць сайта. Абнавіце старонку і паспрабуйце зноў.',
  'editor-session-unavailable': 'Сервер часова не можа праверыць сесію адміністратара. Паспрабуйце пазней.',
  'catalog-runtime-access-denied': 'Сервер каталога не мае патрэбнага доступу. Паведаміце адміністратару.',
  'catalog-writer-unavailable': 'Сэрвіс захавання каталога часова недаступны. Паспрабуйце пазней.',
  'canonical-writer-locked': 'Рэдагаванне каталога часова прыпынена. Паспрабуйце пазней.',
  'release-writes-frozen': 'Ідзе публікацыя змесціва. Паспрабуйце захаваць змену пасля яе заканчэння.',
  'content-snapshot-drift': 'Каталог змяніўся. Абнавіце даныя і праверце змены яшчэ раз.',
  'draft-conflict': 'Чарнавік змяніўся. Абнавіце яго перад публікацыяй.',
  'category-has-children': 'Спачатку перанясіце або выдаліце падкатэгорыі.',
  'unknown-parent-category': 'Бацькоўская катэгорыя не знойдзена. Абнавіце спіс і праверце сувязі.',
  'invalid-category-ancestry': 'Праверце ўкладзенасць катэгорый. Цыклы і занадта глыбокія галіны забароненыя.',
  'unknown-prayer-membership': 'Звязаная малітва больш не даступная. Абнавіце спіс малітваў.',
  'invalid-canonical-content': 'Выяўлена неадпаведнасць у каталогу. Паведаміце адміністратару.',
  'legacy-mirror-drift': 'Выяўлена неадпаведнасць у каталогу. Паведаміце адміністратару.',
  'missing-content-index': 'Выяўлена неадпаведнасць у каталогу. Паведаміце адміністратару.',
  'orphan-content-index': 'Выяўлена неадпаведнасць у каталогу. Паведаміце адміністратару.',
  'invalid-content-version': 'Сервер не можа пацвердзіць версію каталога. Паведаміце адміністратару.',
  'content-policy-rejected': 'Выпраўце непадтрыманае фарматаванне або спасылку перад захаваннем.',
  'content-transaction-too-large': 'Занадта шмат звязаных запісаў для адной аперацыі.',
  'unknown-prayer-tag': 'Тэг больш не даступны. Абнавіце спіс тэгаў.',
  'prayer-tag-dependency': 'Гэты тэг патрэбны для звязанай катэгорыі або функцыі каталога.',
};

function requestReference(error) {
  const id = error?.details?.requestId;
  return typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)
    ? ' Код запыту: ' + id + '.' : '';
}

export function canonicalCatalogErrorMessage(error) {
  const code = firestoreErrorCode(error).replace(/^functions\//, '');
  const reason = error?.message;
  if (reason === 'content-policy-rejected') {
    const diagnostic = error.details?.diagnostics?.[0];
    const path = diagnostic?.path;
    const field = typeof path === 'string' && /^(?:text(?:Format(?:Version)?|Versions(?:\.[A-Za-z0-9-]+)?)?|source(?:Book)?|comment(?:\.content)?)$/u.test(path)
      ? ` Поле ${path}.` : '';
    const hint = diagnostic?.code === 'url-legacy-http' ? ' Патрэбная ўзгодненая замена спасылкі на HTTPS.'
      : typeof diagnostic?.code === 'string' && diagnostic.code.startsWith('anchor-') ? ' Праверце мэту ўнутранай спасылкі.' : '';
    return reasons[reason] + field + hint + requestReference(error);
  }
  if (Object.hasOwn(reasons, reason)) return reasons[reason] + requestReference(error);
  if (code === 'unauthenticated' && !error?.details) {
    return 'Не ўдалося пацвердзіць доступ да каталога. Абнавіце старонку і ўвайдзіце зноў, калі трэба.';
  }
  if (code === 'cancelled') return 'Запыт да сервера перарваўся. Праверце злучэнне і паспрабуйце зноў.' + requestReference(error);
  if (['internal', 'unknown', 'data-loss', 'failed-precondition', 'invalid-argument'].includes(code)) {
    return 'Сервер каталога не змог апрацаваць змену. Паведаміце адміністратару.' + requestReference(error);
  }
  return firestoreErrorMessage({ code }) + requestReference(error);
}

export function catalogSaveNeedsVerification(error) {
  if (typeof error?.details?.commitUncertain === 'boolean') return error.details.commitUncertain;
  return ['unavailable', 'deadline-exceeded', 'unknown', 'internal', 'cancelled']
    .includes(firestoreErrorCode(error).replace(/^functions\//, ''));
}

export function unconfirmedCatalogSaveMessage(error) {
  return 'Вынік захавання не пацверджаны. Абнавіце запіс перад паўторнай спробай.'
    + requestReference(error);
}
