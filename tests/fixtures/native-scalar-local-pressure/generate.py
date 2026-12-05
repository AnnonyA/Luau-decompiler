"""Deterministic authored fixture; compiled offline with the pinned Luau CLI."""
from pathlib import Path
root=Path(__file__).parent
for case, count in [('fit',158),('near-limit',193)]:
    code=['local observations = 0', 'local checksum = 0', 'local function work(a, b)']
    code.extend(f'    local k{i:03} = a * b + {i}' for i in range(1,count+1))
    code.extend([f'    return k001, k{count//2:03}, k{count:03}', 'end',
            'local operand = setmetatable({}, { __mul = function(_, value)',
            '    observations += 1',
            '    checksum = (checksum * 17 + value + observations) % 65521',
            '    return value',
            'end })',
            'local first, middle, last = work(operand, 3)',
            'print(first, middle, last, observations, checksum)'])
    (root/f'{case}.luau').write_text('\n'.join(code)+'\n')
