local numberValue, word, flag = 10, "abc", false
local function update(n)
    numberValue += n
    word ..= "!"
    flag = not flag
end
update(3)
print(numberValue, word, flag)
update(4)
print(numberValue, word, flag)
