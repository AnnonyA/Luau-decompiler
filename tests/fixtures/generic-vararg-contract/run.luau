local append = require("./subject")
local marker = {}
local base = {marker, false}
local same = append(base, false, 9)
local new = append(base, true, "first", nil, "ignored")
print(same == base, new ~= base, #new, new[1] == marker, new[2] == false, new[3])
