# Native record containing one closure and one import
The native mixed form creates the closure field, then reads the imported
field, then takes the outer callee snapshot. The early control hoists the
import natively, so the two layouts must not be conflated. O2g1 and O2g2 were
compiled with compiler SHA-256
`e5d0cf85a846f3dd1b726ba82b9a7005fc3e344d348a62b47a4d2e7c9cff24e0`.
