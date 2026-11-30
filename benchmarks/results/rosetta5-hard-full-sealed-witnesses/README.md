# Selected exact Hard Full reproductions

These files preserve 17 bytecode inputs from the official Hard Full starting round (149c23c). Each filename is its original SHA-256. The manifest records the exact intended test and profile, the baseline verdict and the report provenance. It does not claim pending fixes or report a tier score.

[Original GitHub Actions run](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46456450462). The two standard Hard profile mutants were mapped by matching entire baseline reconstructed text after the UTC timestamp; matched x5 entries preserve the original gallery's rendered prefix when clipped. The additional seed1990/O2g2+x5 input reproduced the sole bytecode recompilation failure on the same baseline, after matching its independent reference constants. This is the original executable input, not source recompiled from the gallery.
