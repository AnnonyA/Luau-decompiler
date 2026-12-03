local spanning = make(98)
do
    local var1 = make(101)
    local var2 = make(102)
    local var3 = make(103)
    local var4 = make(104)
    local var5 = make(105)
    local var6 = make(106)
    local var7 = make(107)
    local var8 = make(108)
    local var9 = make(109)
    local var10 = make(110)
    local var11 = make(111)
    local function bump(delta)
        var4 = var4 + delta
        return var4
    end
    emit(1, var1, var2, var3, var4, var5, var6, var7, var8, var9, var10, var11, bump)
end
do
    local var1 = make(201)
    local var2 = make(202)
    local var3 = make(203)
    local var4 = make(204)
    local var5 = make(205)
    local var6 = make(206)
    local var7 = make(207)
    local var8 = make(208)
    local var9 = make(209)
    local var10 = make(210)
    local var11 = make(211)
    local function bump(delta)
        var4 = var4 + delta
        return var4
    end
    emit(2, var1, var2, var3, var4, var5, var6, var7, var8, var9, var10, var11, bump)
end
do
    local var1 = make(301)
    local var2 = make(302)
    local var3 = make(303)
    local var4 = make(304)
    local var5 = make(305)
    local var6 = make(306)
    local var7 = make(307)
    local var8 = make(308)
    local var9 = make(309)
    local var10 = make(310)
    local var11 = make(311)
    local function bump(delta)
        var4 = var4 + delta
        return var4
    end
    emit(3, var1, var2, var3, var4, var5, var6, var7, var8, var9, var10, var11, bump)
end
emit(4, spanning)
