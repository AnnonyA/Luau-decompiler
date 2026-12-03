local config, input = ...
local label_text = math.abs(input)
print(label_text)
local value = config.LabelText
print(value, label_text)
return value
