# Suunnitelma: ainesten siivous ja reseptien skaalaus

Tila: vaiheet 1–3, S ja U toteutettu 13.12.2026. Laadittu 13.12.2026.

## Tavoite

Reseptin ainekset voi kertoa tai jakaa kertoimella (esim. 2×, ½×) sovelluksessa ilman tekoälyä.
Edellytys: Ainekset-teksti on yhtenäisessä rivimuodossa, jonka sovellus jäsentää. Nykyiset ~90 reseptiä
siivotaan siihen muotoon kerran Clauden avulla.

## Päätökset

- Ei erillistä numerokenttää: Ainekset-teksti pysyy ainoana totuutena, sovellus jäsentää sen skaalaushetkellä.
- Ei annosmäärä-kenttää; skaalaus pelkällä kertoimella.
- Tekoäly käsittelee vain Ainekset-kentän. Valmistus, Huomiot, tagit ja valmistuskerrat eivät lähde
  käsittelyyn eivätkä muutu.
- Tekoäly: Claude.
- Skaalatut määrät desimaalipilkulla, yksiköitä ei muunneta (12 dl pysyy 12 dl:nä).
- Skaalaus ostoslistaan tehdään myöhemmin omana vaiheenaan.

## Rivimuoto (sopimus tekoälyn, jäsentimen ja käsin kirjoittamisen välillä)

Yksi aines per rivi. Määrä aina rivin alussa.

| Tyyppi | Esimerkki | Skaalataan |
|---|---|---|
| Määrä + yksikkö + aines | `2 dl kermaa` | kyllä |
| Desimaali | `0,5 tl suolaa` | kyllä |
| Väli | `2–3 porkkanaa` | kyllä, molemmat päät |
| Kappalemäärä ilman yksikköä | `2 sipulia` | kyllä |
| Pakkauskoko suluissa yksikön jälkeen | `1 prk (400 g) tomaattimurskaa`, `1 prk (n. 400 g) …` | kyllä, myös sulkeiden määrä |
| Kappalekoko à-merkillä | `2 pkt (à 200 g) fetajuustoa` | vain kappalemäärä, à-koko pysyy |
| Lisätieto pilkun jälkeen (ei numeroita) | `2 sipulia, hienonnettuna` | määrä kyllä |
| Skaalaamaton loppuosa kauttaviivan jälkeen (lisätty 13.12.) | `375 g vettä / 20–22 °C` | määrä kyllä, `/`:n jälkeinen ei (ei myöskään tarkisteta) |
| Ei määrää | `suolaa ja pippuria`, `ripaus muskottia` | ei |
| Ryhmäotsikko | `Kastike:` | ei (ei näy ostoslistassa) |

Sallitut yksiköt: g, kg, ml, cl, dl, l, mm, tl, rkl, kpl, prk, pkt, ps, rs, tlk, pullo, nippu, oksa, viipale, kynsi.
Ei murtolukuja (½, 1/2 → 0,5), ei luettelomerkkejä, ei puolipisteitä (ostoslista pilkkoo puolipisteestä).

## Skaalauksen pyöristys

- Kappalemäärät (kpl tai ei yksikköä, myös kynsi, viipale, prk, pkt, ps, rs, tlk, pullo, nippu, oksa):
  ylöspäin kokonaiseen (½ × 1 muna → 1 muna).
- g, ml: kokonaislukuun, jos vähintään 10 (alle 10: kuten muut, esim. 2,3 g hiivaa).
- Pakkauskoko suluissa kerrotaan tarkalla kertoimella (1 prk (400 g) × 1,5 → 2 prk (600 g)); à-kokoa ei kerrota.
- Muut: alle 1 kaksi desimaalia (0,25 tl), muuten yksi desimaali (1,5 dl). Turhat nollat pois (2,0 → 2).

## Vaiheet

### Vaihe 1 – siivousvienti, tuonti ja jäsennin (koodia)

1. **Jäsennin** (`parseIngredientLine`): palauttaa `{qty, qtyMax, unit, packQty, packUnit, name, note, heading, parsed}`.
   Yhteinen tuonnin tarkistukselle ja skaalaukselle.
2. **Ostoslista**: `splitIngredientsToItems` ohittaa ryhmäotsikkorivit (`…:`). Pakollinen ennen ensimmäistä tuontia.
3. **Siivousvienti** reseptien hallintaan ("Vie ainekset siivottavaksi"): vain tunniste, nimi (kontekstiksi)
   ja Ainekset, alussa tämän tiedoston prompti. Jaa tiedostona / kopioi.
   Muoto:
   ```
   === RESEPTI <recipeId> | <nimi>
   <ainekset>
   === LOPPU
   ```
4. **Tuonti** ("Tuo siivotut ainekset"): liitä teksti tai valitse tiedosto. Useita liitoksia peräkkäin sallittu
   (Claude palauttaa erissä). Esikatselu reseptikohtaisesti: vanha ja uusi rinnakkain, varoitukset
   (tuntematon tunniste, nimi eri, jäsentämättömät rivit, rivimäärä muuttui paljon).
   Napit: Hyväksy / Ohita per resepti, "Hyväksy kaikki ilman varoituksia".
   Tallennus: `ingredients` = uusi, `ingredientsBeforeCleanup` = vanha (vain jos kenttää ei vielä ole), `updatedAt`.
   Muihin kenttiin ei kosketa.

### Vaihe 2 – siivous (käyttäjä)

1. Varmuuskopio: nykyinen "Jaa tiedostona" ilman suodatusta → tiedosto talteen.
2. Siivousvienti → Claude + prompti alla. Claude palauttaa 30 reseptin erissä, "jatka" seuraavaan.
3. Jokainen erä tuodaan ja tarkistetaan esikatselussa.

### Vaihe 3 – skaalaus reseptinäkymään (koodia)

- Ainekset-osion yläpuolelle: ½×, 1×, 2×, 3× ja vapaa kerroin (`type="text" inputmode="decimal"`, pilkku ja piste).
- Skaalattu lista on väliaikainen näkymä, tallennettu resepti ei muutu. Kerroin näkyy selvästi.
- Jäsentämättömät rivit näytetään sellaisinaan ja merkitään (esim. harmaa ⚠).
- Huomautus: valmistusohjeen määriä, aikoja ja lämpötiloja ei skaalata.

### Vaihe S – yksittäisen reseptin siistiminen (koodia, itsenäinen)

Uusien ja muokattavien reseptien ainekset oikeaan muotoon jatkossa. Ei riipu tuonnista eikä jäsentimestä,
joten voidaan toteuttaa milloin tahansa, myös ennen vaihetta 1.

- Muokkausnäkymään (myös uuden reseptin luonti) Ainekset-otsikon viereen nappi **Siisti tekoälyllä**.
- Nappi kokoaa tekstin: yksittäisen reseptin prompti (alla) + rivisäännöt + reseptin nimi + Ainekset-kentän
  nykyinen sisältö (myös tallentamaton). Tyhjällä kentällä ilmoitus, ei mitään lähetetä.
- Toimitus: **Jaa** (Androidin jakovalikko tekstinä, `navigator.share({ text })` → Claude-sovellus) ja
  **Kopioi** leikepöydälle. Jos jakaminen ei ole tuettu, kopioidaan.
- Paluu käsin: käyttäjä kopioi Clauden vastauksen ja liittää Ainekset-kenttään. Ei Liitä-nappia.
  Mitään ei tallennu ennen Tallenna-nappia; Peruuta palauttaa vanhan.
- Vain Ainekset: määriä ei siirretä valmistusohjeesta.
- Rivisäännöt yhtenä vakiona koodissa (`INGREDIENT_FORMAT_RULES`), jota käyttävät sekä tämä nappi että
  vaiheen 1 siivousvienti – säännöt eivät pääse eroamaan toisistaan.

Yksittäisen reseptin prompti (säännöt 1–11 kuten alla olevassa isossa promptissa):

```
Muotoile alla olevan reseptin ainesosalista yhtenäiseen rivimuotoon, jotta ruokaohjelmani voi kertoa
määrät kertoimella. Palauta pelkät ainesrivit yhdessä koodilohkossa ilman muuta tekstiä lohkon sisällä,
jotta voin kopioida ne suoraan ohjelmaan. Jos jouduit tulkitsemaan tai jätit rivin ennalleen, kerro se
lyhyesti koodilohkon jälkeen. Teksti voi olla myös sotkuisesti netistä kopioitu – poimi siitä ainekset ja
jätä muu teksti (mainokset, valmistusvaiheet) pois; tältä osin sääntö 10 rivien poistamisesta ei koske tätä.

<rivisäännöt 1–11>

Resepti: <nimi>
Ainekset:
<Ainekset-kentän teksti>
```

### Vaihe U – uusi resepti netistä tekoälyllä (koodia, itsenäinen)

Vain uusien reseptien kirjaamiseen. Ei riipu muista vaiheista; käyttää samaa `INGREDIENT_FORMAT_RULES`-vakiota.

- Reseptien hallintaan "Uusi resepti" -napin viereen nappi **Uusi resepti tekoälyllä**. Avaa ikkunan:
  1. **Prompti**: Jaa (`navigator.share({ text })` → Claude-sovellus) ja Kopioi. Käyttäjä liittää Clauden
     keskusteluun promptin perään reseptin tekstin (varmempi) tai linkin.
  2. **Tuonti**: tekstikenttä Clauden vastaukselle + Tuo. Ei tiedostovalintaa.
- Tuonnin jäsennys: etsitään lohko `=== UUSI RESEPTI` … `=== LOPPU`; ympäröivä teksti ja koodilohkon
  ``` -merkit ohitetaan. Puuttuva lohko tai nimi → virheilmoitus, ei mitään avata.
- Samanniminen resepti jo olemassa (`normalizeRecipeName`) → varoitus ennen jatkamista.
- Tuonti ei tallenna: avaa nykyisen uuden reseptin näkymän (`startCreateRecipe` + `populateRecipeModal`)
  täytettynä nimellä, aineksilla, valmistuksella ja huomioilla. Käyttäjä tarkistaa, Luo resepti tallentaa
  nykyisellä luontilogiikalla (tekee myös ruokalajin ilman tageja).
- Ei tageja, ei lähdelinkkiä.

Palautusmuoto:

```
=== UUSI RESEPTI
Nimi: <nimi>
## Ainekset
<ainesrivit>
## Valmistus
<numeroidut vaiheet>
## Huomiot
<valinnainen>
=== LOPPU
```

Prompti (rivisäännöt 1–9 kuten isossa promptissa; säännöt 10–11 eivät koske tätä):

```
Muunna alla antamani resepti ruokaohjelmani tuontimuotoon. Resepti on kopioitu netistä tai annan linkin;
jos et pysty avaamaan linkkiä, sano se äläkä arvaa sisältöä.

Palauta resepti yhdessä koodilohkossa täsmälleen tässä muodossa:
=== UUSI RESEPTI
Nimi: <reseptin nimi suomeksi>
## Ainekset
<ainesrivit>
## Valmistus
<vaiheet>
## Huomiot
<lisätiedot tai tyhjä>
=== LOPPU

Ohjeet:
- Kirjoita kaikki suomeksi. Käännä vieraskielinen resepti.
- Muunna ei-metriset yksiköt metrisiksi (cup → dl, oz → g, lb → g, tbsp → rkl, tsp → tl, °F → °C).
  Pyöristä järkeviin keittiömääriin.
- Ainekset: yksi aines per rivi alla olevien rivisääntöjen mukaan. Jokainen valmistuksessa käytetty aines
  ja sen määrä on Ainekset-listassa, ei pelkästään valmistusohjeessa.
- Valmistus: numeroidut vaiheet, yksi vaihe per rivi ("1. ...").
- Huomiot: vain olennaiset lisätiedot (esim. annosmäärä, säilyvyys, vinkit). Ei lähdelinkkiä, ei mainoksia
  eikä sivuston muuta tekstiä.
- Jos jouduit tulkitsemaan jotain, kerro se lyhyesti koodilohkon jälkeen.

<rivisäännöt 1–9>
```

### Myöhemmin

- ~~Skaalaus ostoslistaan (kerroin per ruokalistan päivä).~~ Toteutettu 13.12.2026: kerroin tallentuu myös plans.entries[].scale.
- Samojen ainesten yhdistäminen ostoslistalla eri päiviltä: päätetty 13.12.2026, ettei tehdä.
- ~~Muokkausnäkymä varoittaa riveistä, joita jäsennin ei ymmärrä.~~ Toteutettu 13.12.2026.

## Prompti Claudelle (siivousviennin alkuun)

```
Tämä tiedosto sisältää ruokaohjelmani reseptien ainesosalistat. Tehtäväsi on muuttaa jokaisen reseptin
ainesosalista yhtenäiseen rivimuotoon, jotta ohjelma voi jatkossa kertoa määrät kertoimella.

Syöte: jokainen resepti on lohko
=== RESEPTI <tunniste> | <nimi>
<ainesosat>
=== LOPPU

Palauta täsmälleen samat lohkot samassa järjestyksessä, samoilla tunniste- ja nimiriveillä. Muuta vain
lohkon sisällä olevat ainesrivit. Älä lisää lohkojen sisään mitään muuta.

Rivisäännöt:
1. Yksi aines per rivi. Määrä rivin alussa, sitten yksikkö, sitten aines: "2 dl kermaa".
   "Kermaa 2 dl" → "2 dl kermaa".
2. Määrä on kokonaisluku tai desimaaliluku desimaalipilkulla. Murtoluvut desimaaleiksi: ½ ja 1/2 → 0,5,
   1 1/2 → 1,5, ¼ → 0,25.
3. Välit ajatusviivalla: "2–3 porkkanaa".
4. Yksikkö vain tästä listasta, lyhenteenä: g, kg, ml, cl, dl, l, mm, tl, rkl, kpl, prk, pkt, ps, rs, tlk,
   pullo, nippu, oksa, viipale, kynsi. Muunna kirjoitusasut: "ruokalusikka" → rkl, "teelusikka" → tl,
   "gramma" → g, "purkki" → prk, "paketti" → pkt, "pussi" → ps, "rasia" → rs, "tölkki" → tlk.
   Kappaleina laskettavat ilman yksikköä: "2 sipulia".
5. Pakkauskoko sulkeisiin heti yksikön jälkeen: "1 prk (400 g) tomaattimurskaa".
6. Lisätiedot pilkun jälkeen ilman numeroita: "2 sipulia, hienonnettuna".
7. Jos määrää ei ole, älä keksi sitä: "suolaa", "pippuria maun mukaan", "ripaus muskottia".
8. Ryhmäotsikot omalle rivilleen kaksoispisteeseen päättyen ("Kastike:"), tyhjä rivi ennen otsikkoa.
9. Ei luettelomerkkejä, numerointia eikä puolipisteitä.
10. Älä muuta määriä, aineksia tai niiden järjestystä, älä yhdistä tai poista rivejä, älä muunna yksiköitä
    toisiksi (dl pysyy dl:nä). Korjaa vain muoto ja ilmeiset kirjoitusvirheet.
11. Jos rivi on niin epäselvä, ettet voi muotoilla sitä varmasti, jätä se ennalleen.

Käsittele 30 reseptiä kerrallaan. Kirjoita jokaisen erän jälkeen lohkojen ulkopuolelle lyhyt lista
"Tarkistettavat:" resepteistä ja riveistä, jotka jätit ennalleen tai joissa jouduit tulkitsemaan.
Odota, että kirjoitan "jatka", ennen seuraavaa erää.
```
