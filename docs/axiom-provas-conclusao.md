# Quando a AXIOM conclui e quando deixa sem conclusão

Vale para as investigações do Mercado Demo feitas por agentes reais. O agente escreve os casos e o motor executa. A conclusão depende do registro do laboratório e das regras aprovadas, não só da opinião de quem escreveu o caso.

## O resultado esperado também é conferido

O motor calcula, pelos passos do caso, o que as regras do produto pedem. Um exemplo: uma venda cancelada tem uma única solicitação de estorno, qualquer que seja o número de cancelamentos.

| O que aconteceu                                                                           | Como o caso termina         |
| ----------------------------------------------------------------------------------------- | --------------------------- |
| O esperado segue as regras e o obtido não                                                 | Falhou                      |
| O esperado segue as regras e o obtido também                                              | Passou                      |
| O esperado contraria as regras                                                            | Sem conclusão, com o motivo |
| As regras não definem o resultado, como uma palavra exata do histórico, e houve diferença | Sem conclusão, com o motivo |

Se uma verificação do caso comprova um defeito, ele continua como falha, mesmo que outra verificação esteja errada. O relato avisa qual delas não conta. Um defeito fora da regra citada também continua valendo.

A tabela de execuções mostra a comparação original. Por isso, uma execução pode aparecer como "Falhou" em um caso sem conclusão. No plano e no resultado, os valores desse caso aparecem sem cor de acerto ou de erro.

## Para aprovar, algum caso precisa verificar a regra citada

Um caso pode explorar outro ponto livremente. Mas, se nenhum caso da tentativa verificou o que a regra citada pede, a aprovação não sai. Conferir só que a venda ficou cancelada, por exemplo, não prova o estorno.

## Quando o revisor discorda

- A discordância sobre qualquer caso, do executor (CT) ou do próprio revisor (RV), deixa a revisão como "O revisor discordou". O motivo aparece no histórico e em "O que ficou de fora".
- A tentativa não é aprovada e o reteste não prepara a nota da versão.
- Uma falha comprovada, com a qual o revisor concordou, continua como falha mesmo que ele discorde de outro caso.
- Uma falha que só o revisor reproduziu, com apoio das regras, nunca é descartada por opinião. Ela continua como falha e impede a aprovação.
- Se o caso do revisor falhou na comparação sem apoio das regras, ele fica sem conclusão. O texto diz "falhou na comparação, mas ficou sem conclusão" e traz o motivo. Não é defeito nem achado adicional. Mesmo assim, se nenhum caso do executor comprovou uma falha, a revisão fica divergente. A aprovação nunca sai.

## Limites

- A referência cobre as ações e verificações do Mercado Demo. Outro produto precisa da sua própria referência.
- O motor não avisa sobre um critério do chamado que nenhum caso citou. A aprovação vale para o que foi testado.
- O laboratório não descreve o texto exato do histórico. Só "cancelamento", "solicitação de estorno" e o valor estornado têm apoio nas regras.
- A regra das parcelas pede a ordem e a soma, sem dizer qual parcela recebe o centavo restante.
