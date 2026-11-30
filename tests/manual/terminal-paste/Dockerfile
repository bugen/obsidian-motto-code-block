FROM ubuntu:26.04

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates cowsay figlet fish git lolcat python3 tmux toilet zsh \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --shell /usr/bin/zsh tester

ENV HOME=/home/tester LANG=C.UTF-8
ENV PATH=$PATH:/usr/games
USER tester
WORKDIR /home/tester

RUN git clone --depth 1 https://github.com/ohmyzsh/ohmyzsh.git "$HOME/.oh-my-zsh" \
    && printf '%s\n' \
        'export ZSH="$HOME/.oh-my-zsh"' \
        'ZSH_THEME="robbyrussell"' \
        'zstyle ":omz:update" mode disabled' \
        'plugins=(git)' \
        'source "$ZSH/oh-my-zsh.sh"' \
        > "$HOME/.zshrc"

COPY --chown=tester:tester work/ ./work/

CMD ["zsh"]
