// The days worth a post in Poland in 2027, each with one idea, written for
// Poland and not translated from the UK list: other bank holidays, other
// family days, the Sundays shops may open. Studio lists them under "Upcoming
// occasions" and the assistant reads them through listOccasions.
// pl.occasions.spec.ts checks every date that follows from a rule.

import type { UkOccasion } from './uk.occasions';

export type PlOccasion = Omit<UkOccasion, 'where' | 'expected'>;

// The year the list below covers in full, bank holidays included.
export const PL_OCCASIONS_YEAR = 2027;

export const PL_OCCASIONS: PlOccasion[] = [
  { date: '2027-01-01', name: 'Nowy Rok', bankHoliday: true, idea: 'Napisz, na co cieszysz się w tym roku, i podaj godziny otwarcia na najbliższe dni.' },
  { date: '2027-01-06', name: 'Święto Trzech Króli', bankHoliday: true, idea: 'W środku tygodnia wypada dzień wolny. Dzień wcześniej przypomnij, czy pracujesz i kiedy odpowiesz na wiadomości.' },
  { date: '2027-01-18', to: '2027-01-31', name: 'Ferie zimowe, pierwsza tura', idea: 'Pokaż rodzicom, co mogą zrobić z dziećmi u Ciebie albo w okolicy. Wystarczy lista trzech pomysłów.' },
  { date: '2027-01-21', name: 'Dzień Babci', idea: 'Poproś zespół o jedną radę od babci i zbierz je w jednym poście. Pomysły na prezent pokaż kilka dni wcześniej.' },
  { date: '2027-01-22', name: 'Dzień Dziadka', idea: 'Pokaż rzecz, której nauczył Cię dziadek, albo stare zdjęcie z krótką historią. Zapytaj obserwujących o ich dziadków.' },
  { date: '2027-01-31', name: 'Niedziela handlowa', idea: 'Podaj w piątek godziny otwarcia sklepu na tę niedzielę. Następna niedziela handlowa jest dopiero 21 marca.' },

  { date: '2027-02-01', to: '2027-02-14', name: 'Ferie zimowe, druga tura', idea: 'Masz wolne miejsca w środku dnia? Zaproponuj zajęcia albo wizytę rodzicom, którzy zostali z dziećmi w mieście.' },
  { date: '2027-02-04', name: 'Tłusty Czwartek', idea: 'Zapytaj: z różą, z budyniem czy z czekoladą? Jeśli sprzedajesz pączki, podaj, od której godziny są i do kiedy można zamówić.' },
  { date: '2027-02-09', name: 'Ostatki', idea: 'Ostatni dzień karnawału. Pokaż zdjęcie z firmowej zabawy albo zaproponuj coś na wieczór w swojej okolicy.' },
  { date: '2027-02-09', name: 'Dzień Bezpiecznego Internetu', idea: 'Napisz klientom, z jakiego adresu i konta do nich piszesz i o co nigdy nie prosisz w wiadomości.' },
  { date: '2027-02-14', name: 'Walentynki', idea: 'W tym roku to niedziela, więc prezenty i rezerwacje pokaż tydzień lub dwa wcześniej. W sam dzień wystarczą krótkie życzenia.' },
  { date: '2027-02-15', to: '2027-02-28', name: 'Ferie zimowe, trzecia tura', idea: 'W górach i nad morzem podaj wolne terminy i warunki na miejscu. W mieście pokaż, co jest czynne dla rodzin.' },
  { date: '2027-02-17', name: 'Światowy Dzień Kota', idea: 'Pokaż kota z firmy, z domu albo od klienta. Możesz też polecić lokalne schronisko i napisać, czego teraz potrzebuje.' },

  { date: '2027-03-01', name: 'Narodowy Dzień Pamięci „Żołnierzy Wyklętych”', idea: 'Dzień pamięci. Lepszy będzie spokojny post albo żaden, bez ofert i promocji.' },
  { date: '2027-03-08', name: 'Dzień Kobiet', idea: 'Przedstaw kobietę, która pracuje w Twojej firmie, i niech sama opowie o swojej pracy. Jeśli sprzedajesz kwiaty, podaj godziny odbioru.' },
  { date: '2027-03-15', name: 'Światowy Dzień Konsumenta', idea: 'Odpowiedz prostym językiem na jedno pytanie: jak u Ciebie działa zwrot, reklamacja albo odwołanie wizyty.' },
  { date: '2027-03-21', name: 'Pierwszy Dzień Wiosny', idea: 'Pokaż, co zmienia się u Ciebie na wiosnę: nowy towar, menu, godziny albo widok za oknem.' },
  { date: '2027-03-21', name: 'Niedziela handlowa przed Wielkanocą', idea: 'Ostatnia niedziela na zakupy przed świętami. Podaj godziny otwarcia i termin, do którego przyjmujesz zamówienia.' },
  { date: '2027-03-26', name: 'Wielki Piątek', idea: 'To nie jest dzień ustawowo wolny. Zbierz godziny otwarcia od piątku do poniedziałku na jednej grafice.' },
  { date: '2027-03-27', name: 'Wielka Sobota', idea: 'Handel jest dziś dozwolony tylko do 14.00. Przypomnij o tym rano i napisz, do której odbierasz zamówienia.' },
  { date: '2027-03-28', name: 'Wielkanoc', bankHoliday: true, idea: 'Krótkie życzenia i własne zdjęcie, na przykład świątecznego stołu. Zaplanuj post wcześniej i odpocznij.' },
  { date: '2027-03-28', name: 'Zmiana czasu na letni', idea: 'Śpimy godzinę krócej, i to w samą Wielkanoc. Przypomnij o przestawieniu zegarów, najlepiej w sobotę wieczorem.' },
  { date: '2027-03-29', name: 'Poniedziałek Wielkanocny', bankHoliday: true, idea: 'Zapytaj, kto dziś został oblany wodą. Jeśli dziś pracujesz, podaj godziny.' },

  { date: '2027-04-01', name: 'Prima aprilis', idea: 'Ogłoś produkt, który nie ma prawa istnieć. Żart ma być oczywisty i nie może dotyczyć cen ani godzin otwarcia.' },
  { date: '2027-04-19', to: '2027-04-21', name: 'Europejski Kongres Gospodarczy', idea: 'Jeśli jedziesz do Katowic, napisz wcześniej, z kim chcesz porozmawiać. Po powrocie opisz jedną rzecz, której warto było posłuchać.' },
  { date: '2027-04-22', name: 'Dzień Ziemi', idea: 'Pokaż jedną prawdziwą zmianę w firmie, na przykład mniej opakowań. Podaj liczbę, jeśli ją masz.' },
  { date: '2027-04-23', name: 'Światowy Dzień Książki', idea: 'Zapytaj zespół o książkę, którą każdy poleca znajomym, i sfotografuj cały stos.' },
  { date: '2027-04-25', name: 'Niedziela handlowa', idea: 'Zakupy przed majówką. Podaj godziny otwarcia i pokaż trzy rzeczy, które przydadzą się na wyjazd albo grilla.' },
  { date: '2027-04-30', name: 'Ostatni dzień na rozliczenie PIT', idea: 'Przypomnij o terminie dzień lub dwa wcześniej. Jeśli prowadzisz biuro rachunkowe, napisz, do kiedy przyjmujesz dokumenty.' },

  { date: '2027-05-01', name: 'Święto Pracy', bankHoliday: true, idea: 'W tym roku to sobota, a poniedziałek 3 maja też jest wolny. Podaj godziny na całą majówkę w jednym poście.' },
  { date: '2027-05-02', name: 'Dzień Flagi Rzeczypospolitej Polskiej', idea: 'Pokaż flagę przed firmą albo w swojej miejscowości. Wystarczy zdjęcie i jedno zdanie, bez promocji.' },
  { date: '2027-05-03', name: 'Święto Konstytucji 3 Maja', bankHoliday: true, idea: 'Pokaż, jak święto wygląda w Twojej miejscowości, albo poleć miejsce na spacer w dzień wolny.' },
  { date: '2027-05-04', name: 'Początek matur', idea: 'Życz powodzenia maturzystom. Zapytaj zespół, co kto zdawał i czy przydało się to w pracy.' },
  { date: '2027-05-09', name: 'Dzień Europy', idea: 'Sprzedajesz albo kupujesz w innych krajach Unii? Pokaż na mapie, skąd są Twoi klienci lub dostawcy.' },
  { date: '2027-05-10', to: '2027-05-12', name: 'Egzamin ósmoklasisty', idea: 'Trzy dni egzaminów. Wesprzyj uczniów krótkim, spokojnym postem i nie dokładaj im stresu.' },
  { date: '2027-05-15', name: 'Finał Eurowizji', idea: 'Zrób ankietę: kto wygra i kto powinien był wygrać w zeszłym roku? Wyniki podaj następnego dnia.' },
  { date: '2027-05-16', name: 'Zielone Świątki', bankHoliday: true, idea: 'Święto zawsze wypada w niedzielę. Pokaż zieleń przed firmą, na balkonie albo w okolicy.' },
  { date: '2027-05-20', to: '2027-05-23', name: 'Międzynarodowe Targi Książki w Warszawie', idea: 'Poleć książkę o swojej branży albo autora z Twojego miasta. Zapytaj obserwujących, co teraz czytają.' },
  { date: '2027-05-26', name: 'Dzień Matki', idea: 'Najpierw podaj ostatni dzień zamówień, potem pomysły na prezent. W sam dzień zostaw miejsce na życzenia.' },
  { date: '2027-05-27', name: 'Boże Ciało', bankHoliday: true, idea: 'To czwartek, więc wiele osób weźmie wolny piątek. Napisz, czy pracujesz w piątek i sobotę.' },

  { date: '2027-06-01', name: 'Dzień Dziecka', idea: 'Poproś dzieci z zespołu, żeby opowiedziały albo narysowały, czym zajmuje się Twoja firma.' },
  { date: '2027-06-21', name: 'Dzień Przedsiębiorcy', idea: 'Napisz, skąd wziął się pomysł na firmę i jakiej rady potrzeba było na starcie. Oznacz przedsiębiorcę, od którego się uczysz.' },
  { date: '2027-06-23', name: 'Dzień Ojca', idea: 'Pokaż trzy prezenty w trzech cenach i ostatni dzień zamówień. Możesz też zapytać o najlepszą radę od taty.' },
  { date: '2027-06-24', to: '2027-07-25', name: 'Mistrzostwa Świata kobiet w piłce nożnej', idea: 'Zaproś do typowania wyników albo napisz, gdzie w okolicy można obejrzeć mecz.' },
  { date: '2027-06-25', name: 'Zakończenie roku szkolnego', idea: 'Pogratuluj uczniom i podziękuj nauczycielom. Jeśli latem zmieniasz godziny otwarcia, podaj je właśnie dziś.' },
  { date: '2027-06-27', name: 'Dzień Mikro, Małych i Średnich Przedsiębiorstw', idea: 'Pokaż ludzi, którzy tworzą Twoją firmę, i poleć dwie inne małe firmy z okolicy.' },
  { date: '2027-06-27', name: 'Niedziela handlowa', idea: 'Pierwszy weekend wakacji i otwarte sklepy. Podaj godziny i pokaż, co warto kupić przed wyjazdem.' },
  { date: '2027-06-30', to: '2027-07-03', name: 'Open’er Festival', idea: 'Nie jedziesz do Gdyni? Zapytaj o najlepszy koncert w życiu albo ułóż playlistę, przy której pracuje Twój zespół.' },

  { date: '2027-07-01', name: 'Dzień Psa', idea: 'Pokaż psa z firmy albo psa klienta. Przypomnij też, co zrobić z pupilem na czas urlopu.' },
  { date: '2027-07-09', name: 'Wyniki matur', idea: 'Pogratuluj maturzystom, także tym, którym nie poszło. Opowiedz o kimś z zespołu, kto doszedł do zawodu inną drogą.' },
  { date: '2027-07-30', to: '2027-08-08', name: 'Światowe Jamboree Skautowe', idea: 'Na Wyspę Sobieszewską przyjadą skauci z całego świata. W Gdańsku przygotuj krótki post po angielsku: gdzie jesteś i co masz.' },

  { date: '2027-08-01', name: 'Narodowy Dzień Pamięci Powstania Warszawskiego', idea: 'W tym dniu pamięci lepszy będzie spokojny post albo żaden, bez ofert. Wstrzymaj też posty zaplanowane na 17.00.' },
  { date: '2027-08-15', name: 'Wniebowzięcie Najświętszej Maryi Panny', bankHoliday: true, idea: 'W tym roku święto wypada w niedzielę. Napisz, czy w weekend pracujesz, zwłaszcza jeśli masz lokal w turystycznej miejscowości.' },
  { date: '2027-08-29', name: 'Niedziela handlowa przed szkołą', idea: 'Ostatnia niedziela na zakupy przed 1 września. Podaj godziny i pokaż krótką listę rzeczy, o których łatwo zapomnieć.' },
  { date: '2027-08-31', name: 'Dzień Solidarności i Wolności', idea: 'Dzień pamięci o Sierpniu 1980. Jeśli coś publikujesz, niech to będzie spokojny post o historii Twojego miasta, bez ofert.' },

  { date: '2027-09-01', name: 'Początek roku szkolnego', idea: 'Pokaż swoje zdjęcie z pierwszego dnia szkoły i poproś zespół o to samo. Podaj też nowe godziny, jeśli po wakacjach się zmieniają.' },
  { date: '2027-09-09', to: '2027-09-26', name: 'Mistrzostwa świata siatkarzy w Polsce', idea: 'Turniej odbywa się u nas. Zaproś do typowania wyników, a w mieście z meczami podaj godziny otwarcia i dojazd.' },
  { date: '2027-09-26', name: 'Maraton Warszawski', idea: 'Kibicuj znajomym z trasy. Jeśli działasz w Warszawie, dzień wcześniej napisz, jak do Ciebie dotrzeć mimo zmian w ruchu.' },
  { date: '2027-09-30', name: 'Dzień Chłopaka', idea: 'Drobny upominek albo miłe słowo wystarczą. Pokaż mały prezent ze swojej oferty albo podziękuj kolegom z pracy.' },

  { date: '2027-10-01', name: 'Międzynarodowy Dzień Kawy', idea: 'Pokaż, jaką kawę pije każdy w zespole. Zapytaj obserwujących o ich pierwszą kawę dnia.' },
  { date: '2027-10-10', name: 'Światowy Dzień Zdrowia Psychicznego', idea: 'Napisz o jednej rzeczy, która pomaga Twojemu zespołowi w trudnym tygodniu. Spokojny ton, bez oferty.' },
  { date: '2027-10-14', name: 'Dzień Edukacji Narodowej', idea: 'Podziękuj nauczycielowi, który nauczył Cię czegoś ważnego. Możesz zapytać obserwujących, kogo oni pamiętają.' },
  { date: '2027-10-31', name: 'Halloween', idea: 'Przebierz witrynę, psa albo logo i daj ludziom głosować. Jutro Wszystkich Świętych, więc zakończ zabawę dziś.' },
  { date: '2027-10-31', name: 'Zmiana czasu na zimowy', idea: 'Śpimy godzinę dłużej. Zapytaj, na co ludzie ją przeznaczą, i sprawdź godziny otwarcia w swoich profilach.' },

  { date: '2027-11-01', name: 'Wszystkich Świętych', bankHoliday: true, idea: 'W tym dniu zadumy lepszy będzie spokojny post albo żaden, bez ofert. Godziny otwarcia podaj kilka dni wcześniej.' },
  { date: '2027-11-11', name: 'Narodowe Święto Niepodległości', bankHoliday: true, idea: 'Pokaż flagę albo obchody w swojej miejscowości, bez rabatów na tę okazję. Dzień wcześniej podaj, czy pracujesz w piątek.' },
  { date: '2027-11-26', name: 'Black Friday', idea: 'Kilka dni wcześniej podaj dokładną godzinę startu. Przy cenie po obniżce pokaż też najniższą cenę z 30 dni przed obniżką.' },
  { date: '2027-11-29', name: 'Andrzejki', idea: 'Zrób wróżbę dla klientów: trzy obrazki do wyboru i trzy zabawne przepowiednie w komentarzu.' },
  { date: '2027-11-29', name: 'Cyber Monday', idea: 'Jedna oferta, jeden link i jedna godzina zakończenia. Sprawdź wcześniej, czy link działa na telefonie.' },
  { date: '2027-11-30', name: 'Giving Tuesday, Światowy Dzień Dobroczynności', idea: 'Wybierz jedną lokalną organizację, napisz, jak jej pomagasz, i podaj link, żeby inni też mogli.' },

  { date: '2027-12-04', name: 'Barbórka', idea: 'Podziękuj górnikom, zwłaszcza jeśli działasz na Śląsku. Jeśli znasz kogoś, kto pracuje pod ziemią, zapytaj, czy opowie o swojej pracy.' },
  { date: '2027-12-05', name: 'Pierwsza niedziela handlowa przed świętami', idea: 'Jutro mikołajki, więc pokaż drobne upominki, które można kupić od ręki. Podaj godziny otwarcia.' },
  { date: '2027-12-06', name: 'Mikołajki', idea: 'Zostaw coś małego w bucie: krótką poradę, przepis albo niespodziankę do zamówienia. Pokaż też, co zespół dał sobie nawzajem.' },
  { date: '2027-12-12', name: 'Druga niedziela handlowa przed świętami', idea: 'Podaj ostatni dzień zamówień z dostawą przed Wigilią. Przypnij ten post na górze profilu.' },
  { date: '2027-12-13', name: 'Dzień Pamięci Ofiar Stanu Wojennego', idea: 'W tym dniu pamięci lepszy będzie spokojny post albo żaden, bez ofert. Świąteczne promocje przesuń na inny dzień.' },
  { date: '2027-12-19', name: 'Trzecia niedziela handlowa przed świętami', idea: 'Ostatnia niedziela na zakupy przed Wigilią. Pokaż prezenty, które można odebrać na miejscu, i bony, jeśli je masz.' },
  { date: '2027-12-24', name: 'Wigilia Bożego Narodzenia', bankHoliday: true, idea: 'Dzień wolny od pracy. Złóż krótkie życzenia rano, a potem zostaw telefon.' },
  { date: '2027-12-25', name: 'Boże Narodzenie, pierwszy dzień', bankHoliday: true, idea: 'Podziękuj klientom za rok jednym zdjęciem zespołu. Zaplanuj post wcześniej, żeby mieć wolne.' },
  { date: '2027-12-26', name: 'Boże Narodzenie, drugi dzień', bankHoliday: true, idea: 'Podaj godziny otwarcia między świętami a Nowym Rokiem na jednej grafice.' },
  { date: '2027-12-31', name: 'Sylwester', idea: 'Pokaż swój rok w pięciu zdjęciach i dodaj jedną lekcję z tych dwunastu miesięcy. Dodaj godziny otwarcia na początek stycznia.' },
];

// Everything that takes place between two days, both included.
export const plOccasionsBetween = (from: string, to: string): PlOccasion[] =>
  PL_OCCASIONS.filter((o) => o.date <= to && (o.to ?? o.date) >= from);
