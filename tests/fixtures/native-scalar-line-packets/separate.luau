local numberValue = 10
local word = "abc"
local flag = false
local function update(n)
    numberValue += n
    word ..= "!"
    flag = not flag
end
update(3)
print(numberValue, word, flag)
update(4)
print(numberValue, word, flag)
