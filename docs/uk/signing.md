# Підпис і нотаризація macOS-додатку

**Українська** · [English](../en/signing.md)

Підпис необов'язковий. Без змінних нижче `npm run desktop:dist` і
`npm run desktop:dist:dev` збирають додаток з ad-hoc підписом, як і раніше: він працює, але Gatekeeper
під час першого запуску просить правий клік → «Відкрити».

Конфіги лежать у `desktop/electron-builder.cjs` (реліз) і
`desktop/electron-builder.dev.cjs` (dev, розширює релізний). Entitlements для
hardened runtime лежать у `desktop/entitlements.mac.plist`.

## Що його вмикає

| Змінні | Результат |
| --- | --- |
| жодних | ad-hoc підпис, без hardened runtime, без нотаризації |
| `CONSILIUM_SIGN=1`, або `CSC_LINK`, або `CSC_NAME` | підпис Developer ID з hardened runtime |
| те саме плюс облікові дані нотаризації (нижче) | підписаний, нотаризований і зі stapled-квитком |

- `CONSILIUM_SIGN=1` бере сертифікат «Developer ID Application» з login keychain.
- `CSC_NAME` обирає сертифікат за іменем, наприклад `Developer ID Application: Jane Doe (TEAMID)`.
- `CSC_LINK` це шлях, URL або base64 експортованого `.p12`; `CSC_KEY_PASSWORD` це його пароль.

## Одноразове налаштування

1. **Сертифікат.** Створити сертифікат Developer ID може лише Account Holder команди.
   У Xcode → Settings → Accounts → (команда) → Manage Certificates → `+` → Developer ID
   Application. Або на developer.apple.com → Certificates → `+` → Developer ID Application, з
   CSR з Keychain Access → Certificate Assistant → Request a Certificate From a
   Certificate Authority.
2. **Проміжні сертифікати.** Сертифікат вважається дійсним, лише коли його видавець є в
   keychain. Встановіть ці з https://www.apple.com/certificateauthority/ подвійним
   клацанням:
   - Worldwide Developer Relations - G3 (видає сертифікати «Apple Development»)
   - Developer ID - G2 (видає сертифікати «Developer ID Application»)
3. **Перевірка.** `security find-identity -v -p codesigning` має показати
   `Developer ID Application: … (TEAMID)` серед дійсних ідентичностей.
4. **Облікові дані нотаризації.** Пароль для застосунку з appleid.apple.com → Sign-In and
   Security → App-Specific Passwords. Team ID з developer.apple.com → Membership details.

Облікові дані нотаризації, будь-що одне:

- `APPLE_KEYCHAIN_PROFILE`: профіль, один раз збережений через `notarytool` (найкраще для
  локальних збірок, пароль лишається в keychain);
- `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` (використовуються в CI);
- `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` (ключ App Store Connect API).

## Локальна збірка

Один раз збережіть облікові дані нотаризації; `notarytool` спитає пароль для застосунку:

```bash
xcrun notarytool store-credentials consilium --apple-id you@example.com --team-id TEAMID
```

Потім зберіть:

```bash
CONSILIUM_SIGN=1 APPLE_KEYCHAIN_PROFILE=consilium npm run desktop:dist:dev
```

Нотаризація завантажує додаток в Apple і зазвичай триває кілька хвилин.

Перевірте результат:

```bash
codesign --verify --deep --strict --verbose=2 "release-dev/mac-arm64/Consilium Dev.app"
spctl -a -vv "release-dev/mac-arm64/Consilium Dev.app"
```

`spctl` має вивести `accepted` і `source=Notarized Developer ID`.

## CI (release.yml)

Експортуйте сертифікат Developer ID разом із приватним ключем з Keychain Access як `.p12`,
потім додайте секрети репозиторію:

- `CSC_LINK`: `base64 -i DeveloperID.p12 | pbcopy`, вставлене як значення
- `CSC_KEY_PASSWORD`: пароль `.p12`
- `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`: як вище

`scripts/set-signing-secrets.sh DeveloperID.p12` задає `CSC_LINK`, `CSC_KEY_PASSWORD` і
`APPLE_APP_SPECIFIC_PASSWORD`, питаючи обидва паролі в терміналі.

Без `CSC_LINK` workflow збирає без підпису, точно як раніше. З усіма п'ятьма випуск
підписаний і нотаризований, а з його опису зникає підказка про правий клік → «Відкрити».

## Якщо щось не так

- **«This operation can only be performed by the Account Holder.»** Xcode не вважає вас
  власником команди. Перевірте developer.apple.com → Account: прийміть банер з новою Program License
  Agreement, якщо він є, переконайтеся, що Membership має статус Active, а ваша роль Account Holder.
  Щойно оплаченому членству може знадобитися до 48 годин. Потім видаліть і знову додайте
  Apple ID у Xcode → Settings → Accounts.
- **«0 valid identities found», хоча сертифікат є в keychain.** Бракує проміжного
  сертифіката або він прострочений; встановіть ті, що з кроку 2.
- **Додаток падає на старті після підпису.** Бракує entitlement; порівняйте
  `codesign -d --entitlements - <app>` з `desktop/entitlements.mac.plist`.

## Випуск

`npm run release` ставить на поточний `develop` тег `v<версія з package.json>` і пушить
його; далі release.yml збирає, підписує, нотаризує й публікує. Спершу підніміть версію через
pull request.

Зі змінною репозиторію `PUBLISH_SOURCE=true` (Settings → Secrets and variables →
Actions → Variables) workflow також пушить вихідний код у `Nuclominus/consilium-app`
одним комітом на випуск, зробленим через `git archive`. Шляхи з позначкою `export-ignore` у
`.gitattributes` (workflows, git-хуки, `CLAUDE.md`) туди не потрапляють. Секрети підпису ніколи не
покидають цей репозиторій. `RELEASES_TOKEN` потребує Contents read/write на `consilium-app`.

## Оновлення додатку

Релізна збірка оновлюється сама через electron-updater (`desktop/updater.mjs`). Секція `publish`
у конфігу збирання вказує на останній випуск `Nuclominus/consilium-app`; `npm run desktop:dist`
збирає з `--publish never`, тож electron-builder лише записує `latest-mac.yml` і `.zip.blockmap`,
а release.yml завантажує їх поруч із `.zip`. Назви `.zip` і `latest-mac.yml` не змінюйте: yml
посилається на zip за назвою. macOS встановлює оновлення, лише якщо воно підписане тим самим
Developer ID, що й запущений додаток, тож кожен публічний випуск має бути підписаний.
Dev-збірка не має `publish` і ніколи не перевіряє оновлень.
