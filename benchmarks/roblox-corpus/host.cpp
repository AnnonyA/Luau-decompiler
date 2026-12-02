// Load the exact compiled bytecodes with the same pinned Luau VM as the compiler.
#include <lua.h>
#include "Luau/Lexer.h"
#include <vector>
#include <lualib.h>
#include <cstdio>
#include <fstream>
#include <iterator>
#include <string>

static std::string root;
static bool load(lua_State* L, const std::string& filename, const std::string& name, int env)
{
    std::ifstream file(filename, std::ios::binary);
    if (!file) { lua_pushfstring(L, "cannot read %s", filename.c_str()); return false; }
    const std::string bytecode((std::istreambuf_iterator<char>(file)), {});
    return luau_load(L, name.c_str(), bytecode.data(), bytecode.size(), env) == 0;
}
static int module(lua_State* L)
{
    size_t size;
    const char* str = luaL_checklstring(L, 1, &size);
    const std::string path(str, size);
    luaL_checktype(L, 2, LUA_TTABLE);
    if (path.empty() || path.front() == '/' || path.find("..") != std::string::npos ||
        path.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-/ .") != std::string::npos)
        luaL_error(L, "invalid fixture path");
    if (!load(L, root + "/" + path + ".luac", "@" + path, 2)) lua_error(L);
    return 1;
}
// Match the standalone Luau REPL's bounded GC API for upstream weak tests.
static int collect(lua_State* L)
{
    const std::string mode = luaL_optstring(L, 1, "collect");
    if (mode == "count")
    {
        lua_pushinteger(L, lua_gc(L, LUA_GCCOUNT, 0));
        return 1;
    }
    if (mode != "collect") luaL_error(L, "unsupported garbage collector operation");
    lua_gc(L, LUA_GCCOLLECT, 0);
    return 0;
}
static int tokens(const char* filename)
{
    std::ifstream file(filename, std::ios::binary);
    if (!file) return 2;
    const std::string source((std::istreambuf_iterator<char>(file)), {});
    std::vector<size_t> starts{0};
    for (size_t i = 0; i < source.size(); ++i)
        if (source[i] == '\n') starts.push_back(i + 1);
    Luau::Allocator alloc;
    Luau::AstNameTable names(alloc);
    Luau::Lexer lexer(source.data(), source.size(), names);
    lexer.setSkipComments(true);
    static const char hex[] = "0123456789abcdef";
    for (const Luau::Lexeme* v = &lexer.next(); v->type != Luau::Lexeme::Eof; v = &lexer.next())
    {
        const auto loc = v->location;
        if (loc.begin.line >= starts.size() || loc.end.line >= starts.size()) return 3;
        const size_t begin = starts[loc.begin.line] + loc.begin.column, end = starts[loc.end.line] + loc.end.column;
        if (end < begin || end > source.size()) return 3;
        std::string encoded;
        for (size_t i = begin; i < end; ++i)
        {
            const unsigned char c = source[i];
            encoded += hex[c >> 4]; encoded += hex[c & 15];
        }
        const auto type = v->type;
        const char* normalized = type == Luau::Lexeme::Name ? "name" : type == Luau::Lexeme::Number ? "number" :
            type == Luau::Lexeme::RawString || type == Luau::Lexeme::QuotedString ? "string" : "-";
        std::printf("%d\t%s\t%s\n", type, normalized, encoded.c_str());
    }
    return 0;
}
int main(int argc, char** argv)
{
    if (argc == 3 && std::string(argv[1]) == "--tokens") return tokens(argv[2]);
    if (argc != 3) { std::fputs("usage: roblox-corpus-host BOOTSTRAP.luac MODULE_ROOT\n", stderr); return 2; }
    root = argv[2];
    lua_State* L = luaL_newstate();
    if (!L) return 2;
    luaL_openlibs(L);
    lua_pushcfunction(L, module, "loadFixture");
    lua_setglobal(L, "loadFixture");
    lua_pushcfunction(L, collect, "collectgarbage");
    lua_setglobal(L, "collectgarbage");
    luaL_sandbox(L);
    luaL_sandboxthread(L);
    const bool ok = load(L, argv[1], "@corpus", 0) && lua_pcall(L, 0, 0, 0) == 0;
    if (!ok) std::fprintf(stderr, "%s\n", lua_tostring(L, -1));
    lua_close(L);
    return ok ? 0 : 1;
}
