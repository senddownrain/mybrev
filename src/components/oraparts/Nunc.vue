<template>
    <div>
        <v-card class="ora ora--canticle" flat>
            <v-card-title class="ora-title">
                ПЕСНЯ СІМЯОНА
            </v-card-title>
            <v-card-text class="ora-text">
                <alternative-text highlight-antiphon-label v-model="antOption" class="ora-ant" :text="ant" aria-label="Выбар антыфоны" />
                
                <!-- <div v-html="ps1"></div> -->
                <p class="ora-sub">
                    <span style="color:red">Лк 2, 29-32</span>
                <br>
                <span style="color:red">Хрыстус – святло народаў і хвала Ізраэля</span>
                </p>
                <PsalmText :html="formatPsalm(nunc)" />
                
                <alternative-text highlight-antiphon-label v-model="antOption" class="ora-ant" :text="ant" :show-picker="false" />
            </v-card-text>
        </v-card>
    </div>
</template>


<script setup>
import { ref } from 'vue';
import PsalmText from '@/components/oraparts/PsalmText.vue';
import AlternativeText from '@/components/oraparts/AlternativeText.vue';
import { formatPsalmHtml } from '@/utils/liturgicalHtml';

defineProps({
    ant: String,
})
const formatPsalm = formatPsalmHtml;
const antOption = ref(0);

const nunc = `
<p>
Цяпер адпускаеш слугу Твайго, Валадару, *<br>
паводле слова Твайго, у спакоі;
</p>
<p>
бо вочы мае ўбачылі збаўленне Тваё, *<br>
якое падрыхтаваў Ты перад абліччам усіх народаў, 
</p>
<p>
святло для асвятлення язычнікаў *<br>
і хвалу народу Твайго Ізраэля.
</p>
<p>
Хвала Айцу і Сыну, *<br>
І Духу Святому.
</p>
<p>
Як была спрадвеку, цяпер і заўсёды, *<br>
і на векі вечныя. Амэн.
</p>`
</script>
