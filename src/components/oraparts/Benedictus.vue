<template>
    <div>
        <v-card class="ora ora--canticle" flat>
            <v-card-title class="ora-title">
                ПЕСНЯ ЗАХАРЫІ
            </v-card-title>
            <v-card-text class="ora-text">
                <alternative-text highlight-antiphon-label v-model="antOption" class="ora-ant" :text="ant" kind="gospel-antiphon" aria-label="Выбар антыфоны" />
                
                <!-- <div v-html="ps1"></div> -->
                <p class="ora-sub">
                    <span style="color:red">Лк 1, 68-79</span>
                <br>
                <span style="color:red">Месія і Яго папярэднік</span>
                </p>
                <PsalmText :html="formatPsalm(ben)" />
               
                <alternative-text highlight-antiphon-label v-model="antOption" class="ora-ant" :text="ant" kind="gospel-antiphon" :show-picker="false" />
            </v-card-text>
        </v-card>
    </div>
</template>


<script setup>
import { ref, watch } from 'vue';
import { gospelCycleIndex } from '@/utils/liturgicalAlternatives';
import { lectionaryCyclesFor } from '@/utils/ordo/season';
import PsalmText from '@/components/oraparts/PsalmText.vue';
import AlternativeText from '@/components/oraparts/AlternativeText.vue';
import { formatPsalmHtml } from '@/utils/liturgicalHtml';

const props = defineProps({
    ant: String,
    officeDate: String,
})
const formatPsalm = formatPsalmHtml;
const antOption = ref(0);
watch(() => [props.ant, props.officeDate], ([ant, date]) => {
    antOption.value = gospelCycleIndex(ant, date ? lectionaryCyclesFor(date).sunday : null);
}, { immediate: true });

const ben = `<p>Благаслаўлёны Пан, Бог Ізраэля, *<br>
бо наведаў і адкупіў народ свой,
</p>
<p>
і ўзняў моц збаўлення для нас *<br>
у доме Давіда, слугі свайго.
</p>
<p>
Як абвясціў спрадвеку *<br>
вуснамі сваіх святых прарокаў,
</p>
<p>
што збавіць нас ад ворагаў нашых *<br>
і ад рук усіх, хто нас ненавідзіць.
</p>
<p>
Каб праявіць міласэрнасць да айцоў нашых *<br>
і нагадаць пра святы запавет свой.
</p>
<p>
Прысягу, якую даў Абрагаму, айцу нашаму, *<br>
дасць нам.
</p>
<p>
Каб, выбаўленыя з рук ворагаў, *<br>
мы без страху служылі Яму
</p>
<p>
ў святасці і справядлівасці перад Ім *<br>
ва ўсе дні нашыя.
</p>
<p>
А ты, дзіцятка, прарокам Найвышэйшага будзеш названа, *<br>
бо пойдзеш прад абліччам Пана падрыхтаваць шляхі Яму,
</p>
<p>
каб даць народу Ягонаму пазнаць збаўленне *<br>
праз адпушчэнне яго грахоў,
</p>
<p>
дзякуючы сардэчнай міласэрнасці нашага Бога,*<br>
у якой наведаў нас Усход з вышыні;
</p>
<p>
каб асвятліць тых, *<br>
хто сядзіць у цемры і ў цені смяротным;
</p>
<p>
каб накіраваць ногі нашыя *<br>
на шлях спакою.
</p>
<p>
Хвала Айцу і Сыну, *<br>
І Духу Святому.
</p>
<p>
Як была спрадвеку, цяпер і заўсёды, *<br>
і на векі вечныя. Амэн.
</p>
`
</script>
