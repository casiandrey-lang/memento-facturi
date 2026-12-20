# Memento Plăți — fișa datelor prelucrate

Referință: Legea nr. 195/2024 privind protecția datelor cu caracter personal (Republica Moldova), aliniată la Regulamentul (UE) 2016/679. Documentul descrie tehnic aplicația; nu este consultanță juridică.

## Ce date
| Categorie | Exemple | Sursă |
|---|---|---|
| Date despre clienți (persoane juridice) | denumire, adresa punctului, facturi, sume, date | raportul PDF din 1C |
| Date personale ale persoanelor de contact | nume, număr de telefon | completate de utilizator (CSV sau manual) |
| Jurnal de lucru | ce mesaj a fost trimis / omis și când | generat în aplicație |
| Setări | termen de plată, semnătură, token Telegram | introduse de utilizator |

## Scop
Reamintirea plății facturilor cu termen depășit, prin mesaje trimise manual de utilizator (Viber / WhatsApp) și PDF de detaliere la cererea clientului.

## Unde stau datele
- **Doar pe dispozitivul utilizatorului**, în stocarea browserului, **criptate** (AES-GCM 256, cheie derivată din PIN cu PBKDF2-SHA256, 310 000 iterații).
- Nu există server propriu și nu există bază de date în cloud.
- Codul aplicației (fără date) este găzduit public pe Cloudflare Pages și GitHub.
- Aplicația nu încarcă resurse de la terți (fonturi și biblioteci găzduite local). Singura conexiune externă posibilă: Telegram Bot API, doar dacă utilizatorul o configurează.

## Cine are acces
Doar utilizatorul dispozitivului, după introducerea PIN-ului. Mesajele și PDF-urile trimise ajung la destinatar prin Viber / WhatsApp / Telegram, conform politicilor acestor platforme.

## Cât timp
- Jurnalul trimiterilor: șters automat după perioada setată (implicit 180 de zile).
- Raportul: înlocuit la fiecare import nou.
- Contactele: până la ștergerea de către utilizator.

## Măsuri de securitate
- Criptarea datelor locale; blocare automată după 10 min de inactivitate sau 5 min în fundal; limitarea încercărilor de PIN.
- Copii de siguranță criptate cu parolă separată (fișier .mpbak).
- Antete de securitate: Content-Security-Policy strictă, X-Frame-Options, Referrer-Policy, Permissions-Policy, HSTS.
- Textul din fișierele importate este afișat escapat (fără execuție de cod).

## Riscuri rămase
- Un PIN scurt poate fi ghicit offline dacă dispozitivul este compromis: se recomandă minimum 8 caractere, cu litere.
- Un dispozitiv deja infectat (malware) poate citi datele în timpul utilizării.
- PIN uitat = date pierdute, fără copie de siguranță.
