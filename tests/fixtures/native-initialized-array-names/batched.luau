local nums = {
    0, -0, 1 / -math.huge, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    13, 14, 15, 16, 1 / 3, 2 ^ 53, 2 ^ 53 + 1, 0.1 + 0.2, 21, 22, 23,
}
for i, n in ipairs(nums) do
    print(i, n, string.format("%.17g", n), 1 / n == math.huge, 1 / n == -math.huge)
end
do
    local nums = { "second table", 77 }
    print(nums[1], nums[2])
end
