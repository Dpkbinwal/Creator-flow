# Brand fonts (FR-WS-02)

Fonts a client's brand kit can pick for captions and Motion scenes. They are bundled because renders must not fetch
anything from the network (captions are burned in by FFmpeg/libass; Motion pages may make no requests).

| Family | File | Source |
|---|---|---|
| Poppins | Poppins-Bold.ttf | google/fonts `ofl/poppins` |
| Archivo Black | ArchivoBlack-Regular.ttf | google/fonts `ofl/archivoblack` |
| Anton | Anton-Regular.ttf | google/fonts `ofl/anton` |
| Bebas Neue | BebasNeue-Regular.ttf | google/fonts `ofl/bebasneue` |
| DM Serif Display | DMSerifDisplay-Regular.ttf | google/fonts `ofl/dmserifdisplay` |

All are licensed under the SIL Open Font License 1.1; each family's licence is in `licences/`. The list the app offers
is `BRAND_FONTS` in `packages/shared/src/api.ts`: add a file here and an entry there to offer another font.
